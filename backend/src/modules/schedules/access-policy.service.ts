import type { PoolClient } from 'pg';
import {
  evaluateSessionPolicy,
  type SessionPolicy,
  type SessionPolicyEvaluation
} from './session-policy.service.js';

export type AccessPolicySource =
  | 'OWNER_BYPASS'
  | 'ADMIN_BYPASS'
  | 'INDIVIDUAL_EXCEPTION'
  | 'ASSIGNED_SCHEDULE'
  | 'COMPANY_DEFAULT'
  | 'LEGACY_COMPANY_DEFAULT';

export interface ScheduleWindow {
  id?: string | null;
  name?: string | null;
  restrictionsEnabled: boolean;
  accessStartTime: string;
  accessEndTime: string;
  accessDays: number[];
  isActive?: boolean;
}

export interface EffectiveAccessPolicy {
  policy: SessionPolicy;
  evaluation: SessionPolicyEvaluation;
  source: AccessPolicySource;
  scheduleId: string | null;
  scheduleName: string | null;
  exceptionId: string | null;
  exceptionName: string | null;
  bypassed: boolean;
}

export function mayBypassSchedule(input: {
  isOwner: boolean;
  roleCode: string;
  bypassScheduleRestrictions: boolean;
}): boolean {
  return input.isOwner
    || (
      input.roleCode === 'ADMIN'
      && input.bypassScheduleRestrictions
    );
}

export function mayManageMemberSchedule(input: {
  isOwner: boolean;
  actorMembershipId: string;
  targetMembershipId: string;
  targetRoleCode: string;
}): boolean {
  if (input.targetRoleCode === 'OWNER') return false;
  if (input.isOwner) return true;
  return input.actorMembershipId !== input.targetMembershipId
    && input.targetRoleCode !== 'ADMIN';
}

export function resolveEffectiveSchedule(input: {
  isOwner: boolean;
  roleCode: string;
  bypassScheduleRestrictions: boolean;
  exception?: ScheduleWindow & { id: string; name: string; };
  assignedSchedule?: ScheduleWindow;
  defaultSchedule?: ScheduleWindow;
  legacySchedule: ScheduleWindow;
}): {
  window: ScheduleWindow;
  source: AccessPolicySource;
  exceptionId: string | null;
  exceptionName: string | null;
  bypassed: boolean;
} {
  if (input.isOwner) {
    return {
      window: { ...input.legacySchedule, restrictionsEnabled: false },
      source: 'OWNER_BYPASS',
      exceptionId: null,
      exceptionName: null,
      bypassed: true
    };
  }
  if (
    input.roleCode === 'ADMIN'
    && input.bypassScheduleRestrictions
  ) {
    return {
      window: { ...input.legacySchedule, restrictionsEnabled: false },
      source: 'ADMIN_BYPASS',
      exceptionId: null,
      exceptionName: null,
      bypassed: true
    };
  }
  if (input.exception) {
    return {
      window: input.exception,
      source: 'INDIVIDUAL_EXCEPTION',
      exceptionId: input.exception.id,
      exceptionName: input.exception.name,
      bypassed: false
    };
  }
  if (input.assignedSchedule?.isActive) {
    return {
      window: input.assignedSchedule,
      source: 'ASSIGNED_SCHEDULE',
      exceptionId: null,
      exceptionName: null,
      bypassed: false
    };
  }
  if (input.defaultSchedule?.isActive) {
    return {
      window: input.defaultSchedule,
      source: 'COMPANY_DEFAULT',
      exceptionId: null,
      exceptionName: null,
      bypassed: false
    };
  }
  return {
    window: input.legacySchedule,
    source: 'LEGACY_COMPANY_DEFAULT',
    exceptionId: null,
    exceptionName: null,
    bypassed: false
  };
}

export async function resolveMembershipAccessPolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    membershipId: string;
    userId: string;
    now?: Date;
  }
): Promise<EffectiveAccessPolicy | null> {
  const now = input.now ?? new Date();
  const result = await client.query(
    `SELECT
       m.id AS "membershipId",
       m.preferred_session_duration_minutes AS "preferredSessionDurationMinutes",
       m.bypass_schedule_restrictions AS "bypassScheduleRestrictions",
       r.code AS "roleCode",
       r.is_owner AS "isOwner",
       o.timezone,
       o.max_session_duration_minutes AS "maxSessionDurationMinutes",
       o.access_schedule_enabled AS "legacyRestrictionsEnabled",
       to_char(o.access_start_time, 'HH24:MI:SS') AS "legacyStartTime",
       to_char(o.access_end_time, 'HH24:MI:SS') AS "legacyEndTime",
       o.access_days AS "legacyAccessDays",
       assigned.id AS "assignedScheduleId",
       assigned.name AS "assignedScheduleName",
       assigned.restrictions_enabled AS "assignedRestrictionsEnabled",
       to_char(assigned.access_start_time, 'HH24:MI:SS') AS "assignedStartTime",
       to_char(assigned.access_end_time, 'HH24:MI:SS') AS "assignedEndTime",
       assigned.access_days AS "assignedAccessDays",
       assigned.is_active AS "assignedIsActive",
       company_default.id AS "defaultScheduleId",
       company_default.name AS "defaultScheduleName",
       company_default.restrictions_enabled AS "defaultRestrictionsEnabled",
       to_char(company_default.access_start_time, 'HH24:MI:SS') AS "defaultStartTime",
       to_char(company_default.access_end_time, 'HH24:MI:SS') AS "defaultEndTime",
       company_default.access_days AS "defaultAccessDays",
       company_default.is_active AS "defaultIsActive",
       individual.id AS "exceptionId",
       individual.name AS "exceptionName",
       to_char(individual.access_start_time, 'HH24:MI:SS') AS "exceptionStartTime",
       to_char(individual.access_end_time, 'HH24:MI:SS') AS "exceptionEndTime",
       individual.access_days AS "exceptionAccessDays"
     FROM memberships m
     JOIN roles r
       ON r.id = m.role_id
      AND r.tenant_id = m.tenant_id
     JOIN organizations o
       ON o.id = m.tenant_id
     LEFT JOIN access_schedules assigned
       ON assigned.tenant_id = m.tenant_id
      AND assigned.id = m.access_schedule_id
     LEFT JOIN access_schedules company_default
       ON company_default.tenant_id = o.id
      AND company_default.id = o.default_access_schedule_id
     LEFT JOIN LATERAL (
       SELECT exception_row.*
       FROM access_schedule_exceptions exception_row
       WHERE exception_row.tenant_id = m.tenant_id
         AND exception_row.membership_id = m.id
         AND exception_row.is_active = true
         AND (
           $4::timestamptz AT TIME ZONE o.timezone
         )::date BETWEEN exception_row.valid_from AND exception_row.valid_until
       ORDER BY exception_row.valid_from DESC, exception_row.created_at DESC
       LIMIT 1
     ) individual ON true
     WHERE m.tenant_id = $1
       AND m.id = $2
       AND m.user_id = $3
       AND m.is_active = true
       AND o.is_active = true`,
    [input.tenantId, input.membershipId, input.userId, now.toISOString()]
  );
  const row = result.rows[0];
  if (!row) return null;

  const legacySchedule: ScheduleWindow = {
    restrictionsEnabled: row.legacyRestrictionsEnabled,
    accessStartTime: row.legacyStartTime,
    accessEndTime: row.legacyEndTime,
    accessDays: row.legacyAccessDays
  };
  const selected = resolveEffectiveSchedule({
    isOwner: row.isOwner,
    roleCode: row.roleCode,
    bypassScheduleRestrictions: row.bypassScheduleRestrictions,
    exception: row.exceptionId
      ? {
        id: row.exceptionId,
        name: row.exceptionName,
        restrictionsEnabled: true,
        accessStartTime: row.exceptionStartTime,
        accessEndTime: row.exceptionEndTime,
        accessDays: row.exceptionAccessDays,
        isActive: true
      }
      : undefined,
    assignedSchedule: row.assignedScheduleId
      ? {
        id: row.assignedScheduleId,
        name: row.assignedScheduleName,
        restrictionsEnabled: row.assignedRestrictionsEnabled,
        accessStartTime: row.assignedStartTime,
        accessEndTime: row.assignedEndTime,
        accessDays: row.assignedAccessDays,
        isActive: row.assignedIsActive
      }
      : undefined,
    defaultSchedule: row.defaultScheduleId
      ? {
        id: row.defaultScheduleId,
        name: row.defaultScheduleName,
        restrictionsEnabled: row.defaultRestrictionsEnabled,
        accessStartTime: row.defaultStartTime,
        accessEndTime: row.defaultEndTime,
        accessDays: row.defaultAccessDays,
        isActive: row.defaultIsActive
      }
      : undefined,
    legacySchedule
  });
  const policy: SessionPolicy = {
    timezone: row.timezone,
    maxSessionDurationMinutes: row.maxSessionDurationMinutes,
    preferredSessionDurationMinutes: row.preferredSessionDurationMinutes,
    accessScheduleEnabled: selected.window.restrictionsEnabled,
    accessStartTime: selected.window.accessStartTime,
    accessEndTime: selected.window.accessEndTime,
    accessDays: selected.window.accessDays
  };
  return {
    policy,
    evaluation: evaluateSessionPolicy(policy, now),
    source: selected.source,
    scheduleId: selected.window.id ?? null,
    scheduleName: selected.window.name ?? null,
    exceptionId: selected.exceptionId,
    exceptionName: selected.exceptionName,
    bypassed: selected.bypassed
  };
}
