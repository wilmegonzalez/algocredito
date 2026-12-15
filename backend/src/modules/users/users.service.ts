import bcrypt from 'bcryptjs';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import {
  hasPermission
} from '../../core/security/auth.middleware.js';
import {
  canAdministerRolePermissions,
  legacyRoleFromCode
} from '../../core/security/permissions.js';
import {
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { usersRepository as repository } from './users.repository.js';
import * as usersRepository from './users.repository.js';
import {
  resetMemberPasswordSchema,
  operationalFunctionChangeSchema,
  teamMemberSchema,
  teamMemberUpdateSchema,
  roleMembershipMutationSchema,
  transferOwnershipSchema
} from './users.schemas.js';
import * as operationalFunctions from './operational-functions.repository.js';
import { securityEmailEnabled } from '../email/email.service.js';
import { enqueueNotificationEvent } from '../notifications/notification-events.js';
import * as branchesRepository from '../branches/branches.repository.js';
import * as businessOfficers from '../business-officers/business-officers.service.js';
import {
  resolveMembershipAccessPolicy
} from '../schedules/access-policy.service.js';
import {
  accessMatrix,
  accessSummary,
  type AccessState
} from './access-matrix.rules.js';
import { evaluatePlanResource } from '../subscriptions/plan-limits.repository.js';
import { SYSTEM_ACTOR_IDS, SYSTEM_ROLE_CODES } from '../../shared/system-actors.js';

const isSystemRole = (code: string) => (SYSTEM_ROLE_CODES as readonly string[]).includes(code);
import { resourceLimitError } from '../subscriptions/plan-limits.service.js';
import {
  passwordPolicyMessage,
  tenantPasswordPolicy
} from '../../core/security/password-policy.js';

export const getMe: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const account = await repository.query(
      `SELECT u.id, u.name, u.username, u.email,
              m.id AS "membershipId", m.role, o.id AS "organizationId",
              o.name AS "organizationName", o.currency, o.timezone
       FROM users u
       JOIN memberships m ON m.user_id = u.id AND m.tenant_id = $2
       JOIN organizations o ON o.id = m.tenant_id
       WHERE u.id = $1 AND m.is_active = true AND o.is_active = true`,
      [auth.userId, auth.tenantId]
    );
    res.json(account.rows[0]);
  } catch (error) {
    next(error);
  }
};

const rolePeopleQuery = z.object({
  roleId: uuid,
  group: z.enum(['MEMBERS', 'AVAILABLE', 'ASSIGNED', 'UNAVAILABLE']).default('MEMBERS'),
  status: z.enum(['ALL', 'ACTIVE', 'INACTIVE']).default('ALL'),
  search: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().min(1).max(100000).default(1)
}).strict();

const rosterQuery = z.object({
  filter: z.enum(['', 'ACTIVE', 'INACTIVE', 'PENDING_PASSWORD']).default(''),
  search: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().min(1).max(100000),
  pageSize: z.coerce.number().int().refine(size => [10, 25, 50, 100].includes(size)).default(25)
}).strict();

const memberLookupQuery = z.object({ membershipId: uuid.optional(), userId: uuid.optional() })
  .refine(query => !(query.membershipId && query.userId), 'Usa membershipId o userId, no ambos.');

export const getTeam: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    if (req.query.roleId !== undefined) {
      const query = rolePeopleQuery.parse(req.query);
      if (query.group !== 'MEMBERS' && !hasPermission(auth, 'team.manage')) {
        throw {status: 403, message: 'Necesitas permiso para administrar usuarios.'};
      }
      const listing = await repository.withTenant(auth.tenantId, async client => {
        if (!(await usersRepository.rolesById(client, auth.tenantId, [query.roleId])).length) {
          throw {status: 404, message: 'Rol no disponible.'};
        }
        return usersRepository.rolePeoplePage(client, auth.tenantId, query.roleId,
          auth.membershipId, auth.permissions, query);
      }, { readOnlySnapshot: true });
      res.json(listing);
      return;
    }
    if (req.query.page !== undefined) {
      const query = rosterQuery.parse(req.query);
      const listing = await repository.withTenant(auth.tenantId, client =>
        usersRepository.teamRosterPage(client, auth.tenantId, query), { readOnlySnapshot: true });
      res.json(listing);
      return;
    }
    const lookup = memberLookupQuery.parse(req.query);
    const members = await repository.withTenant(auth.tenantId, async (client) => {
      // Enlace a la ficha por ID de usuario: se resuelve dentro de la empresa,
      // sin descargar el censo; uno ajeno o inexistente devuelve una lista vacía.
      const memberId = lookup.userId === undefined ? lookup.membershipId ?? null
        : await usersRepository.membershipIdForUser(client, auth.tenantId, lookup.userId);
      if (lookup.userId !== undefined && !memberId) return [];
      return usersRepository.teamMembers(client, auth.tenantId, memberId);
    });
    res.json(members);
  } catch (error) {
    next(error);
  }
};

export const postTeam: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = teamMemberSchema.parse(req.body);
    const firstName = data.firstName ?? data.name ?? '';
    const lastName = data.lastName ?? '';
    const displayName = [firstName, lastName].filter(Boolean).join(' ');
    const client = await repository.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [auth.tenantId]);
      /*
       * Durante la prueba el cupo de accesos es del propietario. Se corta
       * antes de crear la cuenta para no dejar un usuario global suelto que
       * después no puede entrar a ninguna parte.
       */
      const cupo = await evaluatePlanResource(client, auth.tenantId, 'USERS');
      if (!cupo.allowed) throw resourceLimitError('USERS', cupo, cupo.upgradeTo);
      const selectedRole = await client.query(
        `SELECT id, code, name, permissions, is_owner
         FROM roles WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, data.roleId]
      );
      if (!selectedRole.rowCount || selectedRole.rows[0].is_owner || isSystemRole(selectedRole.rows[0].code)) {
        await client.query('ROLLBACK');
        res.status(400).json({ message: 'Selecciona un rol asignable de esta empresa.' });
        return;
      }
      const role = selectedRole.rows[0];
      if (!canAdministerRolePermissions(auth, role.permissions)) {
        await client.query('ROLLBACK');
        res.status(403).json({
          message: 'No puedes asignar un rol con permisos superiores a los tuyos.'
        });
        return;
      }
      const additionalRoleIds = [
        ...new Set(data.additionalRoleIds ?? [])
      ].filter((roleId) => roleId !== role.id);
      const additionalRoles = additionalRoleIds.length
        ? await usersRepository.rolesById(
          client, auth.tenantId, additionalRoleIds
        )
        : [];
      if (
        additionalRoles.length !== additionalRoleIds.length
        || additionalRoles.some((extraRole: any) => extraRole.isOwner)
      ) {
        await client.query('ROLLBACK');
        res.status(400).json({
          message: 'Selecciona roles adicionales asignables de esta empresa.'
        });
        return;
      }
      if (additionalRoles.some((extraRole: any) =>
        !canAdministerRolePermissions(auth, extraRole.permissions)
      )) {
        await client.query('ROLLBACK');
        res.status(403).json({
          message: 'No puedes asignar roles con permisos superiores a los tuyos.'
        });
        return;
      }
      const legacyRole = legacyRoleFromCode(role.code);
      if (data.accessScheduleId) {
        const schedule = await client.query(
          `SELECT 1 FROM access_schedules
           WHERE tenant_id = $1 AND id = $2 AND is_active = true`,
          [auth.tenantId, data.accessScheduleId]
        );
        if (!schedule.rowCount) {
          await client.query('ROLLBACK');
          res.status(400).json({ message: 'Selecciona un horario activo de esta empresa.' });
          return;
        }
      }

      const existingIdentity = await client.query(
        `SELECT
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(email)) = $1
           ) AS "emailExists",
           EXISTS (
             SELECT 1 FROM users WHERE lower(btrim(username)) = $2
           ) AS "usernameExists"`,
        [data.email, data.username]
      );
      if (existingIdentity.rows[0].emailExists || existingIdentity.rows[0].usernameExists) {
        await client.query('ROLLBACK');
        res.status(409).json({
          code: existingIdentity.rows[0].emailExists
            ? 'EMAIL_ALREADY_REGISTERED'
            : 'USERNAME_ALREADY_REGISTERED',
          message: existingIdentity.rows[0].emailExists
            ? 'Este correo electrónico ya está registrado.'
            : 'Este nombre de usuario ya está registrado.'
        });
        return;
      }

      const policy = await tenantPasswordPolicy(client, auth.tenantId);
      const passwordError = passwordPolicyMessage(data.password, policy);
      if (passwordError) {
        await client.query('ROLLBACK');
        res.status(400).json({
          code: 'PASSWORD_POLICY_VIOLATION',
          message: passwordError
        });
        return;
      }
      const passwordHash = await bcrypt.hash(data.password, 12);
      const createdUser = await client.query(
        `INSERT INTO users
          (name, given_name, family_name, username, email, password_hash,
           must_change_password, password_changed_at)
         VALUES ($1, $2, NULLIF($3, ''), $4, $5, $6, $7, now())
         RETURNING id, name,
                   COALESCE(given_name, name) AS "firstName",
                   COALESCE(family_name, '') AS "lastName",
                   username, email,
                   must_change_password AS "mustChangePassword"`,
        [
          displayName,
          firstName,
          lastName,
          data.username,
          data.email,
          passwordHash,
          data.requirePasswordChange
        ]
      );
      const user = createdUser.rows[0];

      const membership = await client.query(
        `INSERT INTO memberships (
             tenant_id, user_id, role, role_id,
             preferred_session_duration_minutes, access_schedule_id
           )
           SELECT $1, $2, $3::member_role, $4,
                  LEAST(240, max_session_duration_minutes), $5
           FROM organizations
           WHERE id = $1
           RETURNING id, created_at AS "createdAt"`,
        [
          auth.tenantId, user.id, legacyRole, role.id,
          data.accessScheduleId ?? null
        ]
      );

      await client.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,assigned_by)
        VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,membership_id,role_id) DO NOTHING`,
        [auth.tenantId,membership.rows[0].id,user.id,role.id,auth.userId]);
      await usersRepository.replaceAdditionalRoles(client, {
        tenantId: auth.tenantId,
        membershipId: membership.rows[0].id,
        userId: user.id,
        primaryRoleId: role.id,
        roleIds: additionalRoleIds,
        actorId: auth.userId
      });

      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_ADDED',
        'membership',
        membership.rows[0].id,
        {
          userId: user.id,
          roleId: role.id,
          roleCode: role.code,
          additionalRoleIds,
          accessScheduleId: data.accessScheduleId ?? null,
          requirePasswordChange: user.mustChangePassword
        }
      );
      const effectivePermissions = await usersRepository.effectivePermissions(client, auth.tenantId, membership.rows[0].id);
      const assignedRoles = await usersRepository.membershipRoles(client, auth.tenantId, membership.rows[0].id);
      await client.query('COMMIT');
      res.status(201).json({
        id: membership.rows[0].id,
        userId: user.id,
        name: user.name,
        firstName: user.firstName,
        lastName: user.lastName,
        username: user.username,
        email: user.email,
        role: legacyRole,
        roleId: role.id,
        roleCode: role.code,
        roleName: role.name,
        permissions: effectivePermissions,
        effectivePermissions,
        roles: assignedRoles,
        isTenantOwner: false,
        ownerManagedSchedule: false,
        assignedPortfolioScope: false,
        accessScheduleId: data.accessScheduleId ?? null,
        accessScheduleName: null,
        defaultAccessScheduleName: null,
        bypassScheduleRestrictions: false,
        createdAt: membership.rows[0].createdAt,
        isActive: true,
        mustChangePassword: user.mustChangePassword,
        mfaEnabled: false,
        existingAccount: false
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    next(error);
  }
};

// Las altas/bajas individuales usan exactamente el mismo pipeline de autorización,
// auditoría e invalidación que la edición de acceso. El delta se calcula DESPUÉS
// de bloquear la membresía: nunca reemplaza una lista leída antes de otro cambio.
function memberUpdate(roleMutation?: 'ADD' | 'REMOVE'): RequestHandler { return async (req, res, next) => {
  try {
    let auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const mutationRoleId = roleMutation ? uuid.parse(req.params.roleId) : null;
    if (roleMutation) roleMembershipMutationSchema.parse(req.body ?? {});
    let data = teamMemberUpdateSchema.parse(roleMutation ? {additionalRoleIds: []} : req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const currentResult = await client.query(
        `SELECT m.id, m.user_id, m.role, m.role_id, m.is_active,
                m.access_schedule_id, m.owner_managed_schedule, r.code AS role_code,
                membership_is_owner_237(m.tenant_id,m.id) AS is_owner,
                u.name, u.given_name, u.family_name, u.username, u.email
         FROM memberships m
         JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
         JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = $1 AND m.id = $2
         FOR UPDATE OF m, u`,
        [auth.tenantId, membershipId]
      );
      if (!currentResult.rowCount) return { error: 'NOT_FOUND' } as const;

      const current = currentResult.rows[0];
      if (current.is_owner) return { error: 'OWNER_PROTECTED' } as const;
      if ((SYSTEM_ACTOR_IDS as readonly string[]).includes(current.user_id)) return { error: 'SYSTEM_PROTECTED' } as const;
      if (membershipId === auth.membershipId) return { error: 'SELF_PROTECTED' } as const;
      if (roleMutation) {
        // Revalidar tras esperar el lock: una sesión/actor retirado no puede
        // aprovechar permisos capturados por el middleware antes de la espera.
        const actor = await client.query(
          `SELECT m.is_active AND u.is_active AS active,
                  membership_is_owner_237(m.tenant_id,m.id) AS "isTenantOwner"
           FROM memberships m JOIN users u ON u.id=m.user_id
           WHERE m.tenant_id=$1 AND m.id=$2 AND m.user_id=$3`,
          [auth.tenantId, auth.membershipId, auth.userId]);
        const livePermissions = await usersRepository.effectivePermissions(client, auth.tenantId, auth.membershipId);
        auth = {...auth, permissions: livePermissions, isTenantOwner: actor.rows[0]?.isTenantOwner === true};
        if (!actor.rows[0]?.active || !hasPermission(auth, 'team.manage')) return {error: 'ACTOR_FORBIDDEN'} as const;
        await client.query(
          `SELECT id FROM roles WHERE tenant_id=$1 AND
           (id=$2 OR id IN (SELECT role_id FROM membership_roles WHERE tenant_id=$1 AND membership_id=$3))
           ORDER BY id FOR SHARE`, [auth.tenantId, mutationRoleId, membershipId]);
        const assigned = await usersRepository.membershipRoles(client, auth.tenantId, membershipId);
        const next = new Set(assigned.map(row => row.roleId as string));
        if (roleMutation === 'ADD') next.add(mutationRoleId!);
        else next.delete(mutationRoleId!);
        if (!next.size) return {error: 'LAST_ROLE_PROTECTED'} as const;
        const displayRoleId = next.has(current.role_id) ? current.role_id : [...next].sort()[0]!;
        data = {
          ...data,
          roleId: displayRoleId === current.role_id ? undefined : displayRoleId,
          additionalRoleIds: [...next].filter(roleId => roleId !== displayRoleId)
        };
        // Validar también el rol retirado/no asignado: no aceptar IDs ajenos,
        // protegidos o superiores aunque el reintento no tenga efecto.
        const selected = await usersRepository.rolesById(client, auth.tenantId, [mutationRoleId!]);
        if (selected.length !== 1 || selected[0].isOwner) return {error: 'INVALID_ROLE'} as const;
        if (!canAdministerRolePermissions(auth, selected[0].permissions)) return {error: 'ROLE_ESCALATION'} as const;
      }
      const targetPermissions = await usersRepository.effectivePermissions(
        client, auth.tenantId, membershipId
      );
      const changesRoles = data.roleId !== undefined || data.additionalRoleIds !== undefined;
      const canManageTarget = changesRoles
        ? canAdministerRolePermissions(auth, targetPermissions)
        : targetPermissions.every((permission: string) => hasPermission(auth, permission));
      if (!canManageTarget) {
        return { error: 'TARGET_HIGHER' } as const;
      }

      const selectedRole = data.roleId
        ? await client.query(
          `SELECT id, code, name, permissions, is_owner
             FROM roles WHERE tenant_id = $1 AND id = $2`,
          [auth.tenantId, data.roleId]
        )
        : null;
      if (selectedRole && (!selectedRole.rowCount || selectedRole.rows[0].is_owner || isSystemRole(selectedRole.rows[0].code))) {
        return { error: 'INVALID_ROLE' } as const;
      }
      if (selectedRole && !canAdministerRolePermissions(auth, selectedRole.rows[0].permissions)) {
        return { error: 'ROLE_ESCALATION' } as const;
      }
      if (data.accessScheduleId) {
        const schedule = await client.query(
          `SELECT id
           FROM access_schedules
           WHERE tenant_id = $1 AND id = $2 AND is_active = true`,
          [auth.tenantId, data.accessScheduleId]
        );
        if (!schedule.rowCount) return { error: 'INVALID_SCHEDULE' } as const;
      }
      if (
        data.accessScheduleId !== undefined
        && current.owner_managed_schedule
        && auth.isTenantOwner !== true
      ) {
        return { error: 'OWNER_REQUIRED_SCHEDULE' } as const;
      }
      const roleId = selectedRole?.rows[0].id ?? current.role_id;
      // Roles adicionales: un usuario puede tener varios a la vez. Cada uno
      // se valida igual que el principal (existe, no es el rol de
      // propietario y no escala permisos por encima de quien lo asigna).
      if (data.additionalRoleIds) {
        const extraRoles = await usersRepository.rolesById(
          client, auth.tenantId, data.additionalRoleIds
        );
        if (extraRoles.length !== new Set(data.additionalRoleIds).size) {
          return { error: 'INVALID_ROLE' } as const;
        }
        if (extraRoles.some((role: any) => role.isOwner)) {
          return { error: 'INVALID_ROLE' } as const;
        }
        if (extraRoles.some((role: any) => !canAdministerRolePermissions(auth, role.permissions))) {
          return { error: 'ROLE_ESCALATION' } as const;
        }
      }
      if (roleMutation) {
        const assigned = await usersRepository.membershipRoles(client, auth.tenantId, membershipId);
        const exists = assigned.some(row => row.roleId === mutationRoleId);
        if ((roleMutation === 'ADD' && exists) || (roleMutation === 'REMOVE' && !exists)) {
          return (await usersRepository.teamMembers(client, auth.tenantId, membershipId))[0];
        }
      }
      const roleCode = selectedRole?.rows[0].code ?? current.role_code;
      const legacyRole = selectedRole ? legacyRoleFromCode(roleCode) : current.role;
      const isActive = data.isActive ?? current.is_active;
      /*
       * Reactivar consume cupo igual que dar de alta. Sin esto bastaba con
       * desactivar y volver a activar para saltarse el límite de la prueba.
       */
      if (isActive && !current.is_active) {
        const cupo = await evaluatePlanResource(client, auth.tenantId, 'USERS');
        if (!cupo.allowed) throw resourceLimitError('USERS', cupo, cupo.upgradeTo);
      }
      const firstName = data.firstName ?? current.given_name ?? current.name;
      const lastName = data.lastName ?? current.family_name ?? '';
      const username = data.username ?? current.username;
      const email = data.email ?? current.email;
      const accessScheduleId = data.accessScheduleId !== undefined
        ? data.accessScheduleId
        : current.access_schedule_id;
      const identityChanged = username !== current.username || email !== current.email;
      const roleAssignmentsChanged = Boolean(
        data.roleId !== undefined || data.additionalRoleIds !== undefined
      );
      if (identityChanged) {
        /*
         * La identidad es global. Una membresía en otra empresa, aunque esté
         * desactivada, puede reactivarse: cambiar correo o usuario aquí
         * entregaría esa cuenta a quien controle el nuevo correo.
         */
        const otherMemberships = await client.query(
          `SELECT COUNT(*)::int AS count
           FROM memberships
           WHERE user_id = $1 AND tenant_id <> $2`,
          [current.user_id, auth.tenantId]
        );
        if (otherMemberships.rows[0].count > 0) {
          return { error: 'MULTI_TENANT_USER' } as const;
        }
      }
      await client.query(
        `UPDATE users
         SET name = $2,
             given_name = $3,
             family_name = NULLIF($4, ''),
             username = $5,
             email = $6,
             auth_version = auth_version + CASE WHEN $7 THEN 1 ELSE 0 END
         WHERE id = $1`,
        [
          current.user_id,
          [firstName, lastName].filter(Boolean).join(' '),
          firstName,
          lastName,
          username,
          email,
          identityChanged
        ]
      );
      await client.query(
        `UPDATE memberships
         SET role = $3::member_role,
             role_id = $4,
             is_active = $5,
             access_schedule_id = $6
         WHERE tenant_id = $1 AND id = $2`,
        [
          auth.tenantId,
          membershipId,
          legacyRole,
          roleId,
          isActive,
          accessScheduleId
        ]
      );
      // Roles adicionales antes del cambio: son privilegios y su retirada borra
      // la fila de `membership_roles`; la auditoría es lo único que la recuerda.
      const previousAdditionalRoleIds = data.additionalRoleIds
        ? (await client.query(
          `SELECT role_id AS "roleId" FROM membership_roles
            WHERE tenant_id = $1 AND membership_id = $2 AND is_primary = false
            ORDER BY role_id`,
          [auth.tenantId, membershipId]
        )).rows.map((row: { roleId: string }) => row.roleId)
        : undefined;
      if (data.additionalRoleIds) {
        await usersRepository.replaceAdditionalRoles(client, {
          tenantId: auth.tenantId,
          membershipId,
          userId: current.user_id,
          primaryRoleId: roleId,
          roleIds: data.additionalRoleIds,
          actorId: auth.userId
        });
      }
      if (identityChanged) {
        // Un enlace de recuperación emitido al correo anterior deja de servir, y el
        // cambio queda señalado para que la plataforma aplique su enfriamiento.
        await client.query(
          `UPDATE password_recovery_tokens
              SET invalidated_at = now(), invalidated_reason = 'LOGIN_IDENTITY_CHANGED'
            WHERE user_id = $1 AND used_at IS NULL AND invalidated_at IS NULL`,
          [current.user_id]
        );
        await audit(client, auth.tenantId, auth.userId, 'MEMBER_LOGIN_IDENTITY_CHANGED', 'membership', membershipId, {
          emailChanged: email !== current.email,
          usernameChanged: username !== current.username
        });
      }
      if ((current.is_active && !isActive) || identityChanged || roleAssignmentsChanged) {
        await client.query(
          `UPDATE auth_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               revoked_reason = $3
           WHERE tenant_id = $1
             AND membership_id = $2
             AND revoked_at IS NULL`,
          [
            auth.tenantId,
            membershipId,
            !isActive
              ? 'MEMBERSHIP_DEACTIVATED'
              : identityChanged
                ? 'LOGIN_IDENTITY_CHANGED'
                : 'MEMBERSHIP_ROLES_CHANGED'
          ]
        );
      }
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_UPDATED',
        'membership',
        membershipId,
        {
          previous: {
            name: current.name,
            username: current.username,
            email: current.email,
            roleId: current.role_id,
            isActive: current.is_active,
            accessScheduleId: current.access_schedule_id,
            ...(previousAdditionalRoleIds ? { additionalRoleIds: previousAdditionalRoleIds } : {})
          },
          next: {
            name: [firstName, lastName].filter(Boolean).join(' '),
            username,
            email,
            roleId,
            isActive,
            accessScheduleId,
            ...(data.additionalRoleIds
              ? { additionalRoleIds: [...new Set(data.additionalRoleIds)]
                .filter((id) => id !== roleId).sort() }
              : {})
          }
        }
      );
      // Se devuelve la **misma** fila canónica que sirve el listado. Con una
      // proyección corta, el frontend sustituía la fila con menos datos de
      // los que ya tenía y sucursales, funciones operativas y estado de Caja
      // desaparecían de la pantalla hasta recargar el navegador.
      const rows = await usersRepository.teamMembers(
        client, auth.tenantId, membershipId
      );
      return rows[0];
    });

    if ('error' in updated) {
      if (updated.error === 'NOT_FOUND') {
        res.status(404).json({ message: 'Usuario no encontrado.' });
      } else if (updated.error === 'OWNER_PROTECTED') {
        res.status(403).json({ message: 'La cuenta propietaria solo puede cambiarse mediante una transferencia.' });
      } else if (updated.error === 'SYSTEM_PROTECTED') {
        res.status(403).json({ message: 'Esta identidad técnica no se administra desde Usuarios.' });
      } else if (updated.error === 'LAST_ROLE_PROTECTED') {
        res.status(409).json({ message: 'Agrega o reemplaza el último rol antes de retirarlo.' });
      } else if (updated.error === 'ACTOR_FORBIDDEN') {
        res.status(403).json({ message: 'Tu acceso ya no autoriza administrar usuarios.' });
      } else if (updated.error === 'INVALID_ROLE') {
        res.status(400).json({ message: 'Selecciona un rol asignable de esta empresa.' });
      } else if (updated.error === 'ROLE_ESCALATION') {
        res.status(403).json({ message: 'No puedes asignar un rol con permisos superiores a los tuyos.' });
      } else if (updated.error === 'TARGET_HIGHER') {
        res.status(403).json({
          message: 'No puedes administrar una cuenta con permisos superiores a los tuyos.'
        });
      } else if (updated.error === 'INVALID_SCHEDULE') {
        res.status(400).json({ message: 'Selecciona un horario activo de esta empresa.' });
      } else if (updated.error === 'MULTI_TENANT_USER') {
        res.status(409).json({
          message: 'Esta cuenta pertenece a varias empresas. El usuario debe cambiar su correo o username desde un proceso central de identidad.'
        });
      } else if (updated.error === 'OWNER_REQUIRED_SCHEDULE') {
        res.status(403).json({
          message: 'Solo el propietario puede cambiar el horario de un administrador.'
        });
      } else {
        res.status(400).json({ message: 'No puedes cambiar tu propio rol o desactivar tu acceso.' });
      }
      return;
    }

    res.json(updated);
  } catch (error) {
    next(error);
  }
}; }

export const patchTeamByMembershipId = memberUpdate();
export const putMemberRole = memberUpdate('ADD');
export const deleteMemberRole = memberUpdate('REMOVE');

export const postTeamByMembershipIdResetPassword: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const data = resetMemberPasswordSchema.parse(req.body);
    if (membershipId === auth.membershipId) {
      res.status(400).json({
        message: 'Para cambiar tu propia contraseña utiliza la pantalla de cambio de clave.'
      });
      return;
    }
    const reset = await repository.withTenant(auth.tenantId, async (client) => {
      const targetResult = await client.query(
        `SELECT m.id, m.user_id, m.is_active, membership_is_owner_237(m.tenant_id,m.id) AS is_owner,
                  u.is_active AS "userIsActive", u.email, u.name
           FROM memberships m
           JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
           JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.id = $2
           FOR UPDATE OF m, u`,
        [auth.tenantId, membershipId]
      );
      if (!targetResult.rowCount) return { error: 'NOT_FOUND' } as const;
      const target = targetResult.rows[0];
      if (target.is_owner) return { error: 'OWNER_PROTECTED' } as const;
      if (!target.is_active || !target.userIsActive) return { error: 'INACTIVE' } as const;
      const targetPermissions = await usersRepository.effectivePermissions(
        client, auth.tenantId, membershipId
      );
      if (targetPermissions.some(
        (permission: string) => !hasPermission(auth, permission)
      )) {
        return { error: 'TARGET_HIGHER' } as const;
      }

      // También las membresías desactivadas: reactivarlas no debe entregar una contraseña ajena.
      const otherMemberships = await client.query(
        `SELECT COUNT(*)::int AS count
           FROM memberships
           WHERE user_id = $1 AND tenant_id <> $2`,
        [target.user_id, auth.tenantId]
      );
      if (otherMemberships.rows[0].count > 0) {
        return { error: 'MULTI_TENANT_USER' } as const;
      }

      const policy = await tenantPasswordPolicy(client, auth.tenantId);
      const passwordError = passwordPolicyMessage(data.temporaryPassword, policy);
      if (passwordError) return { error: 'PASSWORD_POLICY', message: passwordError } as const;
      const passwordHash = await bcrypt.hash(data.temporaryPassword, 12);

      await client.query(
        `UPDATE users
           SET password_hash = $2,
               must_change_password = $3,
               password_changed_at = now(),
               auth_version = auth_version + 1
           WHERE id = $1`,
        [target.user_id, passwordHash, data.requirePasswordChange]
      );
      await client.query(
        `UPDATE auth_sessions
           SET revoked_at = CURRENT_TIMESTAMP,
               revoked_reason = 'PASSWORD_RESET'
           WHERE tenant_id = $1
             AND user_id = $2
             AND revoked_at IS NULL`,
        [auth.tenantId, target.user_id]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_PASSWORD_RESET',
        'membership',
        membershipId,
        { requirePasswordChange: data.requirePasswordChange }
      );
      /*
       * Aviso de seguridad por correo: se guarda la intención en el outbox,
       * dentro de esta transacción, y el worker la envía después del COMMIT
       * (processSecurityEmails). Así un restablecimiento revertido no avisa,
       * SMTP no retiene la transacción ni sus bloqueos, y un fallo posterior
       * queda reintentable en vez de perderse. Con el correo deshabilitado no
       * se encola nada, como antes.
       */
      if (await securityEmailEnabled(client, auth.tenantId)) {
        const version = await client.query(
          'SELECT auth_version AS "authVersion" FROM users WHERE id = $1',
          [target.user_id]
        );
        await enqueueNotificationEvent(client, {
          tenantId: auth.tenantId,
          eventType: 'PASSWORD_CHANGED',
          aggregateType: 'security_email',
          aggregateId: membershipId,
          actorUserId: auth.userId,
          affectedUserId: target.user_id,
          title: 'Contraseña restablecida',
          body: 'Aviso de seguridad por correo.',
          resourceType: 'profile',
          resourceId: target.user_id,
          metadata: { action: 'MEMBER_PASSWORD_RESET' },
          deduplicationKey: `security-email:password-reset:${target.user_id}:${version.rows[0].authVersion}`
        });
      }
      return {
        membershipId,
        mustChangePassword: data.requirePasswordChange
      };
    });

    if ('error' in reset) {
      if (reset.error === 'PASSWORD_POLICY') {
        res.status(400).json({
          code: 'PASSWORD_POLICY_VIOLATION',
          message: reset.message
        });
        return;
      }
      const messages = {
        NOT_FOUND: 'Usuario no encontrado.',
        OWNER_PROTECTED: 'La contraseña del propietario no puede restablecerse desde Usuarios.',
        INACTIVE: 'Activa el acceso del usuario antes de restablecer su contraseña.',
        TARGET_HIGHER: 'No puedes restablecer la contraseña de un usuario con permisos superiores a los tuyos.',
        MULTI_TENANT_USER: 'Esta cuenta pertenece a otras empresas. Por seguridad debe cambiar su propia contraseña.'
      };
      const errorCode = reset.error as keyof typeof messages;
      const status = errorCode === 'NOT_FOUND'
        ? 404
        : errorCode === 'MULTI_TENANT_USER' ? 409 : 403;
      res.status(status).json({ message: messages[errorCode] });
      return;
    }
    res.json(reset);
  } catch (error) {
    next(error);
  }
};

export const postTeamTransferOwnership: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = transferOwnershipSchema.parse(req.body);
    if (data.targetMembershipId === auth.membershipId) {
      res.status(400).json({ message: 'Ya eres el propietario de esta empresa.' });
      return;
    }

    const transferred = await repository.withTenant(auth.tenantId, async (client) => {
      await client.query(
        'SELECT id FROM organizations WHERE id = $1 FOR UPDATE',
        [auth.tenantId]
      );
      const currentOwner = await client.query(
        `SELECT m.id,m.user_id,membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM memberships m
           WHERE m.tenant_id = $1 AND m.id = $2 AND m.is_active = true
           FOR UPDATE OF m`,
        [auth.tenantId, auth.membershipId]
      );
      if (!currentOwner.rows[0]?.is_owner) return { error: 'NOT_OWNER' } as const;

      const target = await client.query(
        `SELECT m.id, m.user_id, u.name, u.email
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = $1 AND m.id = $2
             AND m.is_active = true AND u.is_active = true
           FOR UPDATE OF m`,
        [auth.tenantId, data.targetMembershipId]
      );
      if (!target.rowCount) return { error: 'TARGET_NOT_FOUND' } as const;

      const systemRoles = await client.query(
        `SELECT id, code, is_owner FROM roles
           WHERE tenant_id = $1 AND (is_owner OR (is_system AND code='ADMIN'))
           ORDER BY id FOR SHARE`,
        [auth.tenantId]
      );
      const ownerRoleId = systemRoles.rows.find((role) => role.is_owner)?.id;
      const adminRoleId = systemRoles.rows.find((role) => role.code === 'ADMIN')?.id;
      if (!ownerRoleId || !adminRoleId) return { error: 'ROLE_CONFIGURATION' } as const;

      // Move the ownership membership explicitly, independent of the display
      // role retained for older sessions and the platform directory.
      await client.query(`DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2 AND role_id=$3`,
        [auth.tenantId,auth.membershipId,ownerRoleId]);

      await client.query(
        `UPDATE memberships
           SET role = 'ADMIN', role_id = $3, owner_managed_schedule = true,
               bypass_schedule_restrictions = false
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, auth.membershipId, adminRoleId]
      );
      await client.query(
        `UPDATE memberships
           SET role = 'OWNER', role_id = $3, is_active = true, owner_managed_schedule = false,
               bypass_schedule_restrictions = false
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, data.targetMembershipId, ownerRoleId]
      );
      await client.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id,assigned_by)
        VALUES ($1,$2,$3,$4,$7),($1,$5,$6,$8,$7)
        ON CONFLICT (tenant_id,membership_id,role_id) DO NOTHING`, [
        auth.tenantId,auth.membershipId,currentOwner.rows[0].user_id,adminRoleId,
        data.targetMembershipId,target.rows[0].user_id,auth.userId,ownerRoleId
      ]);
      await client.query(`UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP,revoked_reason='OWNERSHIP_TRANSFERRED'
        WHERE tenant_id=$1 AND membership_id=ANY($2::uuid[]) AND revoked_at IS NULL`,
        [auth.tenantId,[auth.membershipId,data.targetMembershipId]]);
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'OWNERSHIP_TRANSFERRED',
        'membership',
        data.targetMembershipId,
        {
          previousOwnerMembershipId: auth.membershipId,
          newOwnerMembershipId: data.targetMembershipId,
          newOwnerUserId: target.rows[0].user_id
        }
      );
      return {
        previousOwnerMembershipId: auth.membershipId,
        newOwnerMembershipId: data.targetMembershipId,
        newOwnerName: target.rows[0].name,
        newOwnerEmail: target.rows[0].email
      };
    });

    if ('error' in transferred) {
      const messages = {
        NOT_OWNER: 'Solo el propietario actual puede transferir la propiedad.',
        TARGET_NOT_FOUND: 'Selecciona un usuario activo de esta empresa.',
        ROLE_CONFIGURATION: 'Faltan los roles base Propietario o Administrador.'
      };
      const errorCode = transferred.error as keyof typeof messages;
      res.status(errorCode === 'TARGET_NOT_FOUND' ? 400 : 409).json({
        message: messages[errorCode]
      });
      return;
    }
    res.json(transferred);
  } catch (error) {
    next(error);
  }
};

/**
 * Perfil operativo completo de un usuario para la pantalla de edición de
 * Seguridad → Usuarios: tipo operativo, asignaciones de Caja con su historial,
 * secuencias de ingresos y egresos, y los roles asignados.
 *
 * El tipo operativo y los roles son deliberadamente independientes: se leen y
 * se administran por separado, y ninguno se deduce del otro.
 */
export const getTeamMemberProfile: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const profile = await repository.withTenant(auth.tenantId, async (client) => {
      const membership = await client.query(
        `SELECT m.id, m.user_id AS "userId",
                COALESCE(op.function_code, m.operational_type, 'GENERAL') AS "operationalType",
                ci.cashier_code AS "cashierCode", m.role_id AS "roleId", u.name
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN LATERAL (
           SELECT function_code FROM operational_function_assignments
            WHERE tenant_id = m.tenant_id AND user_id = m.user_id AND status = 'ACTIVE'
              AND effective_from <= CURRENT_DATE
              AND (effective_until IS NULL OR effective_until >= CURRENT_DATE)
            ORDER BY effective_from DESC, assigned_at DESC LIMIT 1
         ) op ON true
         LEFT JOIN cashier_identities_132 ci
           ON ci.tenant_id = m.tenant_id AND ci.user_id = m.user_id
         WHERE m.tenant_id = $1 AND m.id = $2`,
        [auth.tenantId, membershipId]
      );
      if (!membership.rowCount) return null;
      const member = membership.rows[0];
      const roles = await usersRepository.membershipRoles(
        client, auth.tenantId, membershipId
      );
      const permissions = await usersRepository.effectivePermissions(
        client, auth.tenantId, membershipId
      );
      // Historial completo: las asignaciones retiradas nunca se borran y
      // siguen explicando en qué sucursal, bóveda y caja operó el usuario.
      const cashierAssignments = await client.query(
        `SELECT assignment.id, assignment.branch_id AS "branchId",
                branch.name AS "branchName", assignment.vault_id AS "vaultId",
                assignment.cash_register_id AS "cashRegisterId",
                register.name AS "cashRegisterName",
                assignment.currency, assignment.status,
                assignment.effective_from::text AS "effectiveFrom",
                assignment.effective_until::text AS "effectiveUntil",
                assignment.reason, assignment.assigned_at AS "assignedAt",
                assignment.disabled_at AS "disabledAt",
                assignment.disabled_reason AS "disabledReason"
         FROM cash_register_assignments AS assignment
         JOIN branches AS branch
           ON branch.tenant_id = assignment.tenant_id AND branch.id = assignment.branch_id
         LEFT JOIN cash_registers AS register
           ON register.tenant_id = assignment.tenant_id
          AND register.id = assignment.cash_register_id
         WHERE assignment.tenant_id = $1 AND assignment.cashier_user_id = $2
         ORDER BY assignment.status = 'ACTIVE' DESC, assignment.assigned_at DESC`,
        [auth.tenantId, member.userId]
      );
      const officerAssignments = await client.query(
        `SELECT assignment.id, assignment.branch_id AS "branchId",
                branch.name AS "branchName", assignment.vault_id AS "vaultId",
                vault.currency, assignment.status,
                assignment.effective_from::text AS "effectiveFrom",
                assignment.effective_until::text AS "effectiveUntil",
                assignment.reason, assignment.assigned_at AS "assignedAt",
                assignment.disabled_at AS "disabledAt",
                assignment.disabled_reason AS "disabledReason"
         FROM cash_officer_assignments AS assignment
         JOIN branches AS branch
           ON branch.tenant_id = assignment.tenant_id AND branch.id = assignment.branch_id
         JOIN cash_branch_vaults AS vault
           ON vault.tenant_id = assignment.tenant_id AND vault.id = assignment.vault_id
         WHERE assignment.tenant_id = $1 AND assignment.officer_user_id = $2
         ORDER BY assignment.status = 'ACTIVE' DESC, assignment.assigned_at DESC`,
        [auth.tenantId, member.userId]
      );
      return {
        membershipId: member.id,
        userId: member.userId,
        name: member.name,
        operationalType: member.operationalType,
        cashierCode: member.cashierCode ?? null,
        primaryRoleId: member.roleId,
        roles,
        effectivePermissions: permissions,
        cashierAssignments: cashierAssignments.rows,
        // CJ/EG ya no son del cajero: series de la empresa desde la 158.
        officerAssignments: officerAssignments.rows
      };
    });
    if (!profile) {
      res.status(404).json({ message: 'Usuario no encontrado en esta empresa.' });
      return;
    }
    res.json(profile);
  } catch (error) {
    next(error);
  }
};

/**
 * Matriz de acceso efectivo de un usuario.
 *
 * Responde a "¿qué puede hacer esta persona y por qué?" — separando quién le
 * concede cada permiso de qué se lo impide. **Solo explica**: no permite
 * actuar en su nombre, no devuelve secretos y no ejecuta nada.
 */
export const getTeamMemberAccessMatrix: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const result = await repository.withTenant(auth.tenantId, async (client) => {
      const membership = await client.query(
        `SELECT m.id, m.user_id AS "userId", m.is_active AS "isActive",
                COALESCE(op.function_code, m.operational_type, 'GENERAL') AS "operationalType",
                m.mfa_enabled AS "mfaEnabled",
                m.mfa_enrollment_pending AS "mfaEnrollmentPending",
                m.bypass_schedule_restrictions AS "bypassScheduleRestrictions",
                u.name, u.username, u.email,
                u.must_change_password AS "requiresPasswordChange"
         FROM memberships m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN LATERAL (
           SELECT function_code FROM operational_function_assignments
            WHERE tenant_id = m.tenant_id AND user_id = m.user_id AND status = 'ACTIVE'
              AND effective_from <= CURRENT_DATE
              AND (effective_until IS NULL OR effective_until >= CURRENT_DATE)
            ORDER BY effective_from DESC, assigned_at DESC LIMIT 1
         ) op ON true
         WHERE m.tenant_id = $1 AND m.id = $2`,
        [auth.tenantId, membershipId]
      );
      if (!membership.rowCount) return null;
      const member = membership.rows[0];
      const roles = await usersRepository.membershipRoles(
        client, auth.tenantId, membershipId
      );
      const permissions = await usersRepository.effectivePermissions(
        client, auth.tenantId, membershipId
      );
      const assignments = await branchesRepository.userAssignments(
        client, auth.tenantId, member.userId
      );
      const schedule = await resolveMembershipAccessPolicy(client, {
        tenantId: auth.tenantId,
        membershipId,
        userId: member.userId
      });
      const branches = assignments
        .filter((assignment: any) => !assignment.revokedAt)
        .map((assignment: any) => ({
          id: assignment.branchId,
          name: assignment.branchName,
          isPrimary: assignment.isPrimary
        }));
      const state: AccessState = {
        isActive: member.isActive,
        operationalType: member.operationalType,
        roles: roles.map((role: any) => ({
          roleId: role.roleId,
          roleCode: role.roleCode,
          roleName: role.roleName,
          isPrimary: role.isPrimary,
          permissions: role.permissions ?? []
        })),
        effectivePermissions: permissions,
        primaryBranchId: branches.find((branch) => branch.isPrimary)?.id ?? null,
        branches,
        mfaEnabled: member.mfaEnabled,
        mfaEnrollmentPending: member.mfaEnrollmentPending,
        requiresPasswordChange: member.requiresPasswordChange,
        accessScheduleName: schedule?.scheduleName ?? null,
        bypassScheduleRestrictions: member.bypassScheduleRestrictions,
        scheduleAllowsNow: schedule?.evaluation.allowed ?? true
      };
      return {
        membershipId,
        userId: member.userId,
        name: member.name,
        username: member.username,
        email: member.email,
        summary: accessSummary(state),
        roles: state.roles,
        branches: state.branches,
        schedule: schedule
          ? {
            name: schedule.scheduleName,
            source: schedule.source,
            bypassed: schedule.bypassed,
            allowsNow: schedule.evaluation.allowed
          }
          : null,
        matrix: accessMatrix(state)
      };
    });
    if (!result) {
      res.status(404).json({ message: 'Usuario no encontrado.' });
      return;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/** Cambia función operativa; roles RBAC y asignaciones físicas permanecen separados. */
export const changeOperationalFunction: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const data = operationalFunctionChangeSchema.parse(req.body);
    const changed = await repository.withTenant(auth.tenantId, async (client) => {
      const member = await client.query(
        `SELECT m.user_id AS "userId", u.name
           FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE m.tenant_id = $1 AND m.id = $2 AND m.is_active AND u.is_active
          FOR UPDATE OF m`,
        [auth.tenantId, membershipId]
      );
      if (!member.rowCount) return { error: 'MEMBER_NOT_FOUND' } as const;
      if (data.branchId) {
        const branch = await client.query(
          `SELECT 1 FROM branches b
            JOIN user_branch_assignments uba
              ON uba.tenant_id = b.tenant_id AND uba.branch_id = b.id
             AND uba.user_id = $3 AND uba.revoked_at IS NULL
           WHERE b.tenant_id = $1 AND b.id = $2 AND b.status = 'ACTIVE'`,
          [auth.tenantId, data.branchId, member.rows[0].userId]
        );
        if (!branch.rowCount) return { error: 'BRANCH_INVALID' } as const;
      }
      const currentFunction = await operationalFunctions.active(
        client, auth.tenantId, member.rows[0].userId
      );
      await businessOfficers.synchronizeForOperationalFunctionChange(client, {
        tenantId: auth.tenantId,
        userId: member.rows[0].userId,
        previousFunction: currentFunction?.functionCode ?? null,
        nextFunction: data.functionCode,
        effectiveFrom: data.effectiveFrom,
        effectiveUntil: data.effectiveUntil ?? null,
        reason: data.reason,
        actorId: auth.userId
      });
      const transition = await operationalFunctions.transition(client, {
        tenantId: auth.tenantId,
        userId: member.rows[0].userId,
        functionCode: data.functionCode,
        branchId: data.branchId ?? null,
        effectiveFrom: data.effectiveFrom,
        effectiveUntil: data.effectiveUntil ?? null,
        reason: data.reason,
        actorId: auth.userId
      });
      await audit(client, auth.tenantId, auth.userId, 'OPERATIONAL_FUNCTION_CHANGED', 'membership', membershipId, {
        affectedUserId: member.rows[0].userId,
        previousFunction: transition.previousFunction,
        nextFunction: data.functionCode,
        branchId: data.branchId ?? null,
        effectiveFrom: data.effectiveFrom,
        effectiveUntil: data.effectiveUntil ?? null,
        reason: data.reason
      });
      return { ...transition, cashierCode: await operationalFunctions.identityCode(client, auth.tenantId, member.rows[0].userId) };
    });
    if ('error' in changed) {
      const map = changed.error === 'MEMBER_NOT_FOUND'
        ? [404, 'OPERATIONAL_FUNCTION_MEMBER_NOT_FOUND', 'Usuario activo no encontrado.'] as const
        : [422, 'OPERATIONAL_FUNCTION_BRANCH_INVALID', 'Sucursal no existe, no está activa o no pertenece al alcance del usuario.'] as const;
      res.status(map[0]).json({ code: map[1], message: map[2] });
      return;
    }
    res.status(changed.idempotent ? 200 : 201).json(changed);
  } catch (error) {
    if (error instanceof operationalFunctions.OperationalFunctionError) {
      res.status(error.status).json({ code: error.code, message: error.message });
      return;
    }
    next(error);
  }
};
