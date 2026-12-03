import type { RequestHandler } from 'express';
import {
  OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_CATALOG,
  PERMISSION_DEPENDENCIES,
  canAdministerRolePermissions
} from '../../core/security/permissions.js';
import {
  authOf,
  roleFields,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { SYSTEM_ROLE_CODES } from '../../shared/system-actors.js';
import { rolesRepository as repository } from './roles.repository.js';
import { rolePayloadSchema } from './roles.schemas.js';

export const getRoles: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const roles = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT ${roleFields}
           FROM roles r
           WHERE r.tenant_id = $1 AND r.code <> ALL($2::text[])
           ORDER BY r.is_owner DESC, r.is_system DESC, r.name`,
        [auth.tenantId, [...SYSTEM_ROLE_CODES]]
      );
      return result.rows;
    });
    res.json({
      roles,
      permissionCatalog: PERMISSION_CATALOG,
      permissionDependencies: PERMISSION_DEPENDENCIES,
      ownerOnlyGrantPermissions: OWNER_ONLY_GRANT_PERMISSIONS
    });
  } catch (error) {
    next(error);
  }
};

export const postRoles: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = rolePayloadSchema.parse(req.body);
    const permissions = [...new Set(data.permissions)];
    if (
      (auth.role !== 'OWNER' || auth.roleCode !== 'OWNER')
      && permissions.some((permission) =>
        OWNER_ONLY_GRANT_PERMISSIONS.includes(permission as never)
      )
    ) {
      res.status(403).json({
        message: 'Los permisos seleccionados incluyen permisos que solo puede conceder el Propietario.'
      });
      return;
    }
    if (!canAdministerRolePermissions(auth, permissions)) {
      res.status(403).json({
        message: 'No puedes conceder permisos que tu propio acceso no posee.'
      });
      return;
    }
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO roles
          (tenant_id, code, name, description, permissions)
         VALUES (
           $1,
           'CUSTOM_' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
           $2, NULLIF($3, ''), $4::text[]
         )
         RETURNING id, code, name, description, permissions,
                   is_system AS "isSystem", is_owner AS "isOwner",
                   created_at AS "createdAt", updated_at AS "updatedAt",
                   0::int AS "userCount"`,
        [auth.tenantId, data.name, data.description, permissions]
      );
      await audit(client, auth.tenantId, auth.userId, 'ROLE_CREATED', 'role', result.rows[0].id, {
        permissions
      });
      return result.rows[0];
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

export const patchRolesByRoleId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const roleId = uuid.parse(req.params.roleId);
    const data = rolePayloadSchema.parse(req.body);
    const permissions = [...new Set(data.permissions)];
    if (
      (auth.role !== 'OWNER' || auth.roleCode !== 'OWNER')
      && permissions.some((permission) =>
        OWNER_ONLY_GRANT_PERMISSIONS.includes(permission as never)
      )
    ) {
      res.status(403).json({
        message: 'Los permisos seleccionados incluyen permisos que solo puede conceder el Propietario.'
      });
      return;
    }
    if (!canAdministerRolePermissions(auth, permissions)) {
      res.status(403).json({
        message: 'No puedes conceder permisos que tu propio acceso no posee.'
      });
      return;
    }
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, name, is_owner, permissions FROM roles
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [auth.tenantId, roleId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (current.rows[0].is_owner) return { error: 'OWNER_PROTECTED' } as const;
      if (!canAdministerRolePermissions(auth, current.rows[0].permissions)) return { error: 'TARGET_ROLE_HIGHER' } as const;

      const result = await client.query(
        `UPDATE roles
         SET name = $3, description = NULLIF($4, ''), permissions = $5::text[]
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, code, name, description, permissions,
                   is_system AS "isSystem", is_owner AS "isOwner",
                   created_at AS "createdAt", updated_at AS "updatedAt",
                   (SELECT COUNT(DISTINCT membership_id)::int
                      FROM membership_roles
                     WHERE tenant_id = $1 AND role_id = $2) AS "userCount"`,
        [auth.tenantId, roleId, data.name, data.description, permissions]
      );
      // Los permisos efectivos se leen en vivo en backend, pero Angular
      // conserva un snapshot durante la sesión. Revocar solo las sesiones
      // tenant del rol evita UI obsoleta y aplica también las retiradas de
      // permisos sin afectar membresías del mismo usuario en otra empresa.
      await client.query(
        `UPDATE auth_sessions AS session
            SET revoked_at = CURRENT_TIMESTAMP,
                revoked_reason = 'ROLE_PERMISSIONS_CHANGED'
          WHERE session.tenant_id = $1
            AND session.revoked_at IS NULL
            AND EXISTS (
              SELECT 1
                FROM membership_roles AS link
               WHERE link.tenant_id = session.tenant_id
                 AND link.membership_id = session.membership_id
                 AND link.role_id = $2
            )`,
        [auth.tenantId, roleId]
      );
      // Qué se concedió y qué se retiró: con solo la lista nueva no se sabe
      // qué perdió el rol, y el evento anterior puede ya no existir.
      const previousPermissions: string[] = current.rows[0].permissions;
      await audit(client, auth.tenantId, auth.userId, 'ROLE_UPDATED', 'role', roleId, {
        name: data.name,
        previousName: current.rows[0].name,
        permissions,
        previousPermissions,
        granted: permissions.filter((permission) => !previousPermissions.includes(permission)),
        revoked: previousPermissions.filter((permission) => !permissions.includes(permission))
      });
      return result.rows[0];
    });
    if ('error' in updated) {
      res.status(updated.error === 'NOT_FOUND' ? 404 : 403).json({
        message: updated.error === 'NOT_FOUND'
          ? 'Rol no encontrado.'
          : updated.error === 'TARGET_ROLE_HIGHER'
            ? 'No puedes administrar un rol con permisos superiores a los tuyos.'
            : 'El rol Propietario está protegido y no puede editarse.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const deleteRolesByRoleId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const roleId = uuid.parse(req.params.roleId);
    const deleted = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, name, is_system, is_owner, permissions FROM roles
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [auth.tenantId, roleId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (current.rows[0].is_owner) return { error: 'OWNER_PROTECTED' } as const;
      if (!canAdministerRolePermissions(auth, current.rows[0].permissions)) return { error: 'TARGET_ROLE_HIGHER' } as const;
      if (current.rows[0].is_system) return { error: 'SYSTEM_PROTECTED' } as const;
      const assigned = await client.query(
        `SELECT COUNT(DISTINCT membership_id)::int AS count
           FROM membership_roles
          WHERE tenant_id = $1 AND role_id = $2`,
        [auth.tenantId, roleId]
      );
      if (assigned.rows[0].count > 0) return { error: 'ROLE_IN_USE' } as const;
      await client.query(
        'DELETE FROM roles WHERE tenant_id = $1 AND id = $2',
        [auth.tenantId, roleId]
      );
      await audit(client, auth.tenantId, auth.userId, 'ROLE_DELETED', 'role', roleId, {
        name: current.rows[0].name,
        permissions: current.rows[0].permissions
      });
      return { ok: true } as const;
    });
    if ('error' in deleted) {
      const messages = {
        NOT_FOUND: 'Rol no encontrado.',
        OWNER_PROTECTED: 'El rol Propietario no puede eliminarse.',
        SYSTEM_PROTECTED: 'Los roles base no pueden eliminarse; puedes ajustar sus permisos.',
        TARGET_ROLE_HIGHER: 'No puedes eliminar un rol con permisos superiores a los tuyos.',
        ROLE_IN_USE: 'No puedes eliminar un rol mientras tenga usuarios asignados.'
      };
      const errorCode = deleted.error as keyof typeof messages;
      res.status(errorCode === 'NOT_FOUND' ? 404 : 409).json({
        message: messages[errorCode]
      });
      return;
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
