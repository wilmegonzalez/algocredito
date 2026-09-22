import type { RequestHandler } from 'express';
import {
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { schedulesRepository as repository } from './schedules.repository.js';
import {
  accessScheduleSchema
} from './schedules.schemas.js';

export const getAccessSchedules: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const schedules = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `SELECT schedule.id, schedule.name, schedule.description,
                  schedule.restrictions_enabled AS "restrictionsEnabled",
                  to_char(schedule.access_start_time, 'HH24:MI') AS "accessStartTime",
                  to_char(schedule.access_end_time, 'HH24:MI') AS "accessEndTime",
                  schedule.access_days AS "accessDays",
                  schedule.allow_holidays AS "allowHolidays",
                  schedule.is_active AS "isActive",
                  (organization.default_access_schedule_id = schedule.id) AS "isDefault",
                  COUNT(membership.id)::int AS "memberCount",
                  schedule.created_at AS "createdAt",
                  schedule.updated_at AS "updatedAt"
           FROM access_schedules schedule
           JOIN organizations organization
             ON organization.id = schedule.tenant_id
           LEFT JOIN memberships membership
             ON membership.tenant_id = schedule.tenant_id
            AND membership.access_schedule_id = schedule.id
            AND membership.is_active = true
           WHERE schedule.tenant_id = $1
           GROUP BY schedule.id, organization.default_access_schedule_id
           ORDER BY
             (organization.default_access_schedule_id = schedule.id) DESC,
             schedule.is_active DESC,
             schedule.name`,
        [auth.tenantId]
      );
      return result.rows;
    });
    res.json(schedules);
  } catch (error) {
    next(error);
  }
};

export const postAccessSchedules: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const data = accessScheduleSchema.parse(req.body);
    const created = await repository.withTenant(auth.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO access_schedules (
             tenant_id, name, description, restrictions_enabled,
             access_start_time, access_end_time, access_days,
             allow_holidays, created_by
           )
           VALUES (
             $1, $2, NULLIF($3, ''), $4, $5::time, $6::time,
             $7::smallint[], $8, $9
           )
           RETURNING id, name, description,
                     restrictions_enabled AS "restrictionsEnabled",
                     to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                     to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                     access_days AS "accessDays",
                     allow_holidays AS "allowHolidays",
                     is_active AS "isActive",
                     false AS "isDefault", 0::int AS "memberCount",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          auth.tenantId, data.name, data.description,
          data.restrictionsEnabled, data.accessStartTime,
          data.accessEndTime, data.accessDays,
          data.allowHolidays, auth.userId
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'ACCESS_SCHEDULE_CREATED',
        'access_schedule',
        result.rows[0].id,
        { newValue: result.rows[0] }
      );
      return result.rows[0];
    });
    res.status(201).json(created);
  } catch (error) {
    next(error);
  }
};

export const patchAccessSchedulesByScheduleId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const scheduleId = uuid.parse(req.params.scheduleId);
    const data = accessScheduleSchema.parse(req.body);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const currentResult = await client.query(
        `SELECT schedule.*,
                  organization.default_access_schedule_id = schedule.id AS is_default
           FROM access_schedules schedule
           JOIN organizations organization
             ON organization.id = schedule.tenant_id
           WHERE schedule.tenant_id = $1 AND schedule.id = $2
           FOR UPDATE OF schedule`,
        [auth.tenantId, scheduleId]
      );
      if (!currentResult.rowCount) return null;
      const current = currentResult.rows[0];
      if (auth.role !== 'OWNER') {
        const affectsAdministrator = await client.query(
          `SELECT 1
             FROM memberships membership
             JOIN roles role
               ON role.id = membership.role_id
              AND role.tenant_id = membership.tenant_id
             JOIN organizations organization
               ON organization.id = membership.tenant_id
             WHERE membership.tenant_id = $1
               AND membership.is_active = true
               AND role.code = 'ADMIN'
               AND (
                 membership.access_schedule_id = $2
                 OR (
                   membership.access_schedule_id IS NULL
                   AND organization.default_access_schedule_id = $2
                 )
               )
             LIMIT 1`,
          [auth.tenantId, scheduleId]
        );
        if (affectsAdministrator.rowCount) {
          return { error: 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE' } as const;
        }
      }
      const result = await client.query(
        `UPDATE access_schedules
           SET name = $3,
               description = NULLIF($4, ''),
               restrictions_enabled = $5,
               access_start_time = $6::time,
               access_end_time = $7::time,
               access_days = $8::smallint[],
               allow_holidays = $9
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, name, description,
                     restrictions_enabled AS "restrictionsEnabled",
                     to_char(access_start_time, 'HH24:MI') AS "accessStartTime",
                     to_char(access_end_time, 'HH24:MI') AS "accessEndTime",
                     access_days AS "accessDays",
                     allow_holidays AS "allowHolidays",
                     is_active AS "isActive",
                     created_at AS "createdAt", updated_at AS "updatedAt"`,
        [
          auth.tenantId, scheduleId, data.name, data.description,
          data.restrictionsEnabled, data.accessStartTime,
          data.accessEndTime, data.accessDays, data.allowHolidays
        ]
      );
      if (current.is_default) {
        await client.query(
          `UPDATE organizations
             SET access_schedule_enabled = $2,
                 access_start_time = $3::time,
                 access_end_time = $4::time,
                 access_days = $5::smallint[]
             WHERE id = $1`,
          [
            auth.tenantId, data.restrictionsEnabled,
            data.accessStartTime, data.accessEndTime, data.accessDays
          ]
        );
      }
      const response = {
        ...result.rows[0],
        isDefault: current.is_default,
        memberCount: 0
      };
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'ACCESS_SCHEDULE_UPDATED',
        'access_schedule',
        scheduleId,
        { previousValue: current, newValue: response }
      );
      return response;
    });
    if (!updated) {
      res.status(404).json({ message: 'Horario no encontrado.' });
      return;
    }
    if ('error' in updated) {
      res.status(403).json({
        message: 'Solo el propietario puede modificar un horario que controla el acceso de administradores.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const postAccessSchedulesByScheduleIdDefault: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const scheduleId = uuid.parse(req.params.scheduleId);
    const updated = await repository.withTenant(auth.tenantId, async (client) => {
      const target = await client.query(
        `SELECT id, name, restrictions_enabled,
                  access_start_time, access_end_time, access_days
           FROM access_schedules
           WHERE tenant_id = $1 AND id = $2 AND is_active = true`,
        [auth.tenantId, scheduleId]
      );
      if (!target.rowCount) return null;
      const previous = await client.query(
        'SELECT default_access_schedule_id FROM organizations WHERE id = $1 FOR UPDATE',
        [auth.tenantId]
      );
      const schedule = target.rows[0];
      if (auth.role !== 'OWNER') {
        const administratorsUsingDefault = await client.query(
          `SELECT 1
             FROM memberships membership
             JOIN roles role
               ON role.id = membership.role_id
              AND role.tenant_id = membership.tenant_id
             WHERE membership.tenant_id = $1
               AND membership.is_active = true
               AND membership.access_schedule_id IS NULL
               AND role.code = 'ADMIN'
             LIMIT 1`,
          [auth.tenantId]
        );
        if (administratorsUsingDefault.rowCount) {
          return { error: 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE' } as const;
        }
      }
      await client.query(
        `UPDATE organizations
           SET default_access_schedule_id = $2,
               access_schedule_enabled = $3,
               access_start_time = $4,
               access_end_time = $5,
               access_days = $6
           WHERE id = $1`,
        [
          auth.tenantId, scheduleId, schedule.restrictions_enabled,
          schedule.access_start_time, schedule.access_end_time,
          schedule.access_days
        ]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'DEFAULT_ACCESS_SCHEDULE_CHANGED',
        'organization',
        auth.tenantId,
        {
          previousScheduleId: previous.rows[0]?.default_access_schedule_id ?? null,
          scheduleId,
          scheduleName: schedule.name
        }
      );
      return { scheduleId };
    });
    if (!updated) {
      res.status(404).json({ message: 'Selecciona un horario activo de esta empresa.' });
      return;
    }
    if ('error' in updated) {
      res.status(403).json({
        message: 'Solo el propietario puede cambiar el horario predeterminado mientras controle el acceso de administradores.'
      });
      return;
    }
    res.json(updated);
  } catch (error) {
    next(error);
  }
};

export const deleteAccessSchedulesByScheduleId: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const scheduleId = uuid.parse(req.params.scheduleId);
    const deactivated = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT schedule.id, schedule.name, schedule.is_active,
                  organization.default_access_schedule_id = schedule.id AS is_default
           FROM access_schedules schedule
           JOIN organizations organization
             ON organization.id = schedule.tenant_id
           WHERE schedule.tenant_id = $1 AND schedule.id = $2
           FOR UPDATE OF schedule`,
        [auth.tenantId, scheduleId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (current.rows[0].is_default) return { error: 'DEFAULT_PROTECTED' } as const;
      if (auth.role !== 'OWNER') {
        const assignedAdministrator = await client.query(
          `SELECT 1
             FROM memberships membership
             JOIN roles role
               ON role.id = membership.role_id
              AND role.tenant_id = membership.tenant_id
             WHERE membership.tenant_id = $1
               AND membership.access_schedule_id = $2
               AND membership.is_active = true
               AND role.code = 'ADMIN'
             LIMIT 1`,
          [auth.tenantId, scheduleId]
        );
        if (assignedAdministrator.rowCount) {
          return { error: 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE' } as const;
        }
      }
      await client.query(
        `UPDATE access_schedules SET is_active = false
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, scheduleId]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'ACCESS_SCHEDULE_DEACTIVATED',
        'access_schedule',
        scheduleId,
        {
          previousValue: current.rows[0],
          fallback: 'COMPANY_DEFAULT'
        }
      );
      return { ok: true } as const;
    });
    if ('error' in deactivated) {
      res.status(
        deactivated.error === 'NOT_FOUND'
          ? 404
          : deactivated.error === 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE'
            ? 403
            : 409
      ).json({
        message: deactivated.error === 'NOT_FOUND'
          ? 'Horario no encontrado.'
          : deactivated.error === 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE'
            ? 'Solo el propietario puede desactivar un horario asignado a administradores.'
            : 'El horario predeterminado no puede desactivarse. Selecciona otro predeterminado primero.'
      });
      return;
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};

export const postAccessSchedulesByScheduleIdActivate: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const scheduleId = uuid.parse(req.params.scheduleId);
    const activated = await repository.withTenant(auth.tenantId, async (client) => {
      const current = await client.query(
        `SELECT id, name, is_active
           FROM access_schedules
           WHERE tenant_id = $1 AND id = $2
           FOR UPDATE`,
        [auth.tenantId, scheduleId]
      );
      if (!current.rowCount) return { error: 'NOT_FOUND' } as const;
      if (auth.role !== 'OWNER') {
        const assignedAdministrator = await client.query(
          `SELECT 1
             FROM memberships membership
             JOIN roles role
               ON role.id = membership.role_id
              AND role.tenant_id = membership.tenant_id
             WHERE membership.tenant_id = $1
               AND membership.access_schedule_id = $2
               AND membership.is_active = true
               AND role.code = 'ADMIN'
             LIMIT 1`,
          [auth.tenantId, scheduleId]
        );
        if (assignedAdministrator.rowCount) {
          return { error: 'OWNER_REQUIRED_FOR_ADMIN_SCHEDULE' } as const;
        }
      }
      await client.query(
        `UPDATE access_schedules SET is_active = true
           WHERE tenant_id = $1 AND id = $2`,
        [auth.tenantId, scheduleId]
      );
      await audit(
        client,
        auth.tenantId,
        auth.userId,
        'ACCESS_SCHEDULE_ACTIVATED',
        'access_schedule',
        scheduleId,
        { previousValue: current.rows[0], newValue: { isActive: true } }
      );
      return { ok: true } as const;
    });
    if ('error' in activated) {
      res.status(activated.error === 'NOT_FOUND' ? 404 : 403).json({
        message: activated.error === 'NOT_FOUND'
          ? 'Horario no encontrado.'
          : 'Solo el propietario puede reactivar un horario asignado a administradores.'
      });
      return;
    }
    res.status(204).send();
  } catch (error) {
    next(error);
  }
};
