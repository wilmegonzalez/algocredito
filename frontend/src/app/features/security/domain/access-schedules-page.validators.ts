import type { TeamMember } from '../models/security.models';
import type {
  AccessScheduleExceptionForm,
  AccessScheduleForm
} from './access-schedules-page.types';

const ACCESS_DAY_REQUIREMENT = 'Selecciona al menos un día permitido.';

export function accessScheduleFormRequirement(
  form: AccessScheduleForm
): string {
  return form.restrictionsEnabled && !form.accessDays.length
    ? ACCESS_DAY_REQUIREMENT
    : '';
}

export function accessScheduleExceptionFormRequirement(
  form: AccessScheduleExceptionForm
): string {
  return !form.accessDays.length ? ACCESS_DAY_REQUIREMENT : '';
}

export function canManageAccessScheduleExceptions(
  member: TeamMember,
  canManage: boolean,
  actorIsOwner: boolean,
  actorMembershipId: string | undefined
): boolean {
  if (!canManage || member.roleCode === 'OWNER') return false;
  if (actorIsOwner) return true;
  return member.roleCode !== 'ADMIN'
    && member.id !== actorMembershipId;
}

export function canAssignAccessSchedule(
  member: TeamMember,
  canManage: boolean,
  actorIsOwner: boolean
): boolean {
  return canManage
    && member.roleCode !== 'OWNER'
    && (actorIsOwner || member.roleCode !== 'ADMIN');
}
