import type { RequestHandler } from 'express';
import {
  mayManageMemberSchedule
} from '../../modules/schedules/access-policy.service.js';
import {
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { schedulesRepository as repository } from './schedules.repository.js';
import {
  accessExceptionSchema,
  memberScheduleSchema,
  scheduleBypassSchema
} from './schedules.schemas.js';

export const patchTeamByMembershipIdAccessSchedule: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const data = memberScheduleSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      if (data.accessScheduleId) {
        const schedule = await client.query(
          `SELECT id, name FROM access_schedules
             WHERE tenant_id = $1 AND id = $2 AND is_active = true`,
          [auth.tenantId, data.accessScheduleId]
        );
        if (!schedule.rowCount) return { error: 'INVALID_SCHEDULE' } as const;
      }
      const current = await client.query(
        `SELECT m.id, m.access_schedule_id, m.owner_managed_schedule, membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM memberships m
           WHERE m.tenant_id = $1 AND m.id = $2
           FOR UPDATE OF m`,
        [auth.tenantId, membershipId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (current.rows[0].is_owner) return { error: 'OWNER_BYPASS' } as const;
      if (!mayManageMemberSchedule({
        isOwner: auth.isTenantOwner === true,
        actorMembershipId: auth.membershipId,
        targetMembershipId: membershipId,
        targetIsOwner: current.rows[0].is_owner,
        targetOwnerManagedSchedule: current.rows[0].owner_managed_schedule
      })) {
        return { error: 'OWNER_REQUIRED' } as const;
      }
      await client.query(
        `UPDATE memberships SET access_schedule_id = $3
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, membershipId, data.accessScheduleId]
      );
      const scheduleName = data.accessScheduleId
        ? (
          await client.query(
            'SELECT name FROM access_schedules WHERE tenant_id = $1 AND id = $2',
            [auth.tenantId, data.accessScheduleId]
          )
        ).rows[0]?.name ?? null
        : null;
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_ACCESS_SCHEDULE_CHANGED',
        'membership',
        membershipId,
        {
          previousScheduleId: current.rows[0].access_schedule_id,
          accessScheduleId: data.accessScheduleId,
          scheduleName
        }
      );
      return {
        membershipId,
        accessScheduleId: data.accessScheduleId,
        accessScheduleName: scheduleName
      };
    });
    if ('error' in updated) {
      const message = updated.error === 'NOT_FOUND'
        ? 'Usuario no encontrado.'
        : updated.error === 'OWNER_BYPASS'
          ? 'El propietario no necesita un horario porque siempre puede acceder.'
          : updated.error === 'OWNER_REQUIRED'
            ? 'Solo el propietario puede cambiar el horario de un usuario con horario reservado al propietario.'
            : 'Selecciona un horario activo de esta empresa.';
      res.status(
        updated.error === 'NOT_FOUND'
          ? 404
          : updated.error === 'OWNER_REQUIRED'
            ? 403
            : 400
      ).json({ message });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const patchTeamByMembershipIdScheduleBypass: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const data = scheduleBypassSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const actor = await client.query(
        `SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id
         WHERE m.tenant_id=$1 AND m.id=$2 AND m.user_id=$3 AND m.is_active AND u.is_active
           AND membership_is_owner_237(m.tenant_id,m.id) FOR SHARE OF m`,
        [auth.tenantId,auth.membershipId,auth.userId]
      );
      if (!actor.rowCount) return {error: 'OWNER_REQUIRED'} as const;
      const current = await client.query(
        `SELECT m.id, m.bypass_schedule_restrictions, m.owner_managed_schedule, membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM memberships m
           WHERE m.tenant_id = $1 AND m.id = $2
           FOR UPDATE OF m`,
        [auth.tenantId, membershipId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      const previous = current.rows[0];
      const ownerManagedSchedule = data.ownerManagedSchedule ?? previous.owner_managed_schedule;
      if (previous.is_owner || (data.bypassScheduleRestrictions && !ownerManagedSchedule)) {
        return { error: 'ADMIN_REQUIRED' } as const;
      }
      await client.query(
        `UPDATE memberships
           SET bypass_schedule_restrictions = $3, owner_managed_schedule = $4
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, membershipId, data.bypassScheduleRestrictions, ownerManagedSchedule]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_SCHEDULE_BYPASS_CHANGED',
        'membership',
        membershipId,
        {
          previousValue: current.rows[0].bypass_schedule_restrictions,
          newValue: data.bypassScheduleRestrictions,
          previousOwnerManagedSchedule: previous.owner_managed_schedule,
          ownerManagedSchedule
        }
      );
      return {
        membershipId,
        ownerManagedSchedule,
        bypassScheduleRestrictions: data.bypassScheduleRestrictions
      };
    });
    if ('error' in updated) {
      res.status(updated.error === 'NOT_FOUND' ? 404 : updated.error === 'OWNER_REQUIRED' ? 403 : 400).json({
        message: updated.error === 'NOT_FOUND'
          ? 'Usuario no encontrado.'
          : updated.error === 'OWNER_REQUIRED' ? 'Solo el propietario puede administrar esta política.'
          : 'El bypass de horario solo puede autorizarse para un horario reservado al propietario.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const getTeamByMembershipIdScheduleExceptions: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const exceptions = await repository.withTenant(auth.tenantId, async (client) => {
      const member = await client.query(
        'SELECT 1 FROM memberships WHERE tenant_id = $1 AND id = $2',
        [auth.tenantId, membershipId]
      );
      if (!member.rowCount) return null;
      const result = await client.query(
        `SELECT id, membership_id AS "membershipId", name, reason,
                  valid_from AS "validFrom", valid_until AS "validUntil",
                  to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                  to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                  access_days AS "accessDays",
                  allow_holidays AS "allowHolidays",
                  is_active AS "isActive",
                  created_at AS "createdAt", updated_at AS "updatedAt"
           FROM access_schedule_exceptions
           WHERE tenant_id = $1 AND membership_id = $2
           ORDER BY valid_from DESC, created_at DESC`,
        [auth.tenantId, membershipId]
      );
      return result.rows;
    });
    if (!exceptions) {
      res.status(404).json({ message: 'Usuario no encontrado.' });
      return;
    }
    res.json(exceptions);
  } catch (error) {
    next(error);
  }
};

export const postTeamByMembershipIdScheduleExceptions: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const data = accessExceptionSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const target = await client.query(
        `SELECT m.id, m.owner_managed_schedule, membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM memberships m
           WHERE m.tenant_id = $1 AND m.id = $2 AND m.is_active = true`,
        [auth.tenantId, membershipId]
      );
      if (!target.rowCount) return { error: 'NOT_FOUND' } as const;
      const targetRole = target.rows[0];
      if (targetRole.is_owner) return { error: 'OWNER_BYPASS' } as const;
      if (!mayManageMemberSchedule({
        isOwner: auth.isTenantOwner === true,
        actorMembershipId: auth.membershipId,
        targetMembershipId: membershipId,
        targetIsOwner: targetRole.is_owner,
        targetOwnerManagedSchedule: targetRole.owner_managed_schedule
      })) {
        return { error: 'OWNER_REQUIRED' } as const;
      }
      const overlap = await client.query(
        `SELECT 1 FROM access_schedule_exceptions
           WHERE tenant_id = $1
             AND membership_id = $2
             AND is_active = true
             AND daterange(valid_from, valid_until, '[]')
               && daterange($3::date, $4::date, '[]')`,
        [auth.tenantId, membershipId, data.validFrom, data.validUntil]
      );
      if (overlap.rowCount) return { error: 'OVERLAP' } as const;
      const result = await client.query(
        `INSERT INTO access_schedule_exceptions (
             tenant_id, membership_id, name, reason,
             valid_from, valid_until, access_start_time, access_end_time,
             access_days, allow_holidays, created_by
           )
           VALUES (
             $1, $2, $3, NULLIF($4, ''), $5::date, $6::date,
             $7::time, $8::time, $9::smallint[], $10, $11
           )
           RETURNING id, membership_id AS "membershipId", name, reason,
                     valid_from AS "validFrom", valid_until AS "validUntil",
                     to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                     to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                     access_days AS "accessDays",
                     allow_holidays AS "allowHolidays",
                     is_active AS "isActive",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          auth.tenantId, membershipId, data.name, data.reason,
          data.validFrom, data.validUntil, data.accessStartTime,
          data.accessEndTime, data.accessDays, data.allowHolidays,
          auth.userId
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_SCHEDULE_EXCEPTION_CREATED',
        'access_schedule_exception',
        result.rows[0].id,
        {
          membershipId,
          newValue: result.rows[0]
        }
      );
      return result.rows[0];
    });
    if ('error' in created) {
      const messages = {
        NOT_FOUND: 'Usuario no encontrado o inactivo.',
        OWNER_BYPASS: 'El propietario no necesita excepciones de horario.',
        OWNER_REQUIRED: 'Solo el propietario puede administrar excepciones de administradores o propias.',
        OVERLAP: 'Ya existe una excepción activa que coincide con ese período.'
      };
      const errorCode = created.error as keyof typeof messages;
      res.status(created.error === 'NOT_FOUND' ? 404 : 409).json({
        message: messages[errorCode]
      });
      return;
    }
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

export const patchTeamByMembershipIdScheduleExceptionsByExceptionId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const exceptionId = uuid.parse(req.params.exceptionId);
    const data = accessExceptionSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT exception_row.*, m.owner_managed_schedule, membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM access_schedule_exceptions exception_row
           JOIN memberships m
             ON m.tenant_id = exception_row.tenant_id
            AND m.id = exception_row.membership_id
           WHERE exception_row.tenant_id = $1
             AND exception_row.membership_id = $2
             AND exception_row.id = $3
           FOR UPDATE OF exception_row`,
        [auth.tenantId, membershipId, exceptionId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (!mayManageMemberSchedule({
        isOwner: auth.isTenantOwner === true,
        actorMembershipId: auth.membershipId,
        targetMembershipId: membershipId,
        targetIsOwner: current.rows[0].is_owner,
        targetOwnerManagedSchedule: current.rows[0].owner_managed_schedule
      })) {
        return { error: 'OWNER_REQUIRED' } as const;
      }
      const overlap = await client.query(
        `SELECT 1 FROM access_schedule_exceptions
           WHERE tenant_id = $1
             AND membership_id = $2
             AND id <> $3
             AND is_active = true
             AND daterange(valid_from, valid_until, '[]')
               && daterange($4::date, $5::date, '[]')`,
        [
          auth.tenantId, membershipId, exceptionId,
          data.validFrom, data.validUntil
        ]
      );
      if (overlap.rowCount) return { error: 'OVERLAP' } as const;
      const result = await client.query(
        `UPDATE access_schedule_exceptions
           SET name = $4,
               reason = NULLIF($5, ''),
               valid_from = $6::date,
               valid_until = $7::date,
               access_start_time = $8::time,
               access_end_time = $9::time,
               access_days = $10::smallint[],
               allow_holidays = $11
           WHERE tenant_id = $1 AND membership_id = $2 AND id = $3
           RETURNING id, membership_id AS "membershipId", name, reason,
                     valid_from AS "validFrom", valid_until AS "validUntil",
                     to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                     to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                     access_days AS "accessDays",
                     allow_holidays AS "allowHolidays",
                     is_active AS "isActive",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          auth.tenantId, membershipId, exceptionId,
          data.name, data.reason, data.validFrom, data.validUntil,
          data.accessStartTime, data.accessEndTime,
          data.accessDays, data.allowHolidays
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_SCHEDULE_EXCEPTION_UPDATED',
        'access_schedule_exception',
        exceptionId,
        {
          membershipId,
          previousValue: current.rows[0],
          newValue: result.rows[0]
        }
      );
      return result.rows[0];
    });
    if ('error' in updated) {
      const messages = {
        NOT_FOUND: 'Excepción no encontrada.',
        OWNER_REQUIRED: 'Solo el propietario puede administrar excepciones de administradores o propias.',
        OVERLAP: 'Ya existe una excepción activa que coincide con ese período.'
      };
      const errorCode = updated.error as keyof typeof messages;
      res.status(updated.error === 'NOT_FOUND' ? 404 : 409).json({
        message: messages[errorCode]
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const deleteTeamByMembershipIdScheduleExceptionsByExceptionId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const membershipId = uuid.parse(req.params.membershipId);
    const exceptionId = uuid.parse(req.params.exceptionId);
    const deactivated = await repository.withTenant(auth.tenantId, async (client) => {
      const target = await client.query(
        `SELECT exception_row.*, m.owner_managed_schedule, membership_is_owner_237(m.tenant_id,m.id) AS is_owner
           FROM access_schedule_exceptions exception_row
           JOIN memberships m
             ON m.tenant_id = exception_row.tenant_id
            AND m.id = exception_row.membership_id
           WHERE exception_row.tenant_id = $1
             AND exception_row.membership_id = $2
             AND exception_row.id = $3
           FOR UPDATE OF exception_row`,
        [auth.tenantId, membershipId, exceptionId]
      );
      if (!target.rowCount) return { error: 'NOT_FOUND' } as const;
      if (!mayManageMemberSchedule({
        isOwner: auth.isTenantOwner === true,
        actorMembershipId: auth.membershipId,
        targetMembershipId: membershipId,
        targetIsOwner: target.rows[0].is_owner,
        targetOwnerManagedSchedule: target.rows[0].owner_managed_schedule
      })) {
        return { error: 'OWNER_REQUIRED' } as const;
      }
      await client.query(
        `UPDATE access_schedule_exceptions SET is_active = false
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, exceptionId]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'MEMBER_SCHEDULE_EXCEPTION_DEACTIVATED',
        'access_schedule_exception',
        exceptionId,
        {
          membershipId,
          previousValue: target.rows[0]
        }
      );
      return { ok: true } as const;
    });
    if ('error' in deactivated) {
      res.status(deactivated.error === 'NOT_FOUND' ? 404 : 403).json({
        message: deactivated.error === 'NOT_FOUND'
          ? 'Excepción no encontrada.'
          : 'Solo el propietario puede administrar excepciones de administradores o propias.'
      });
      return;
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
