import type {
  AccessSchedule,
  RoleDefinition,
  TeamMember
} from '../models/security.models';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type {
  TeamBranchSaveState,
  TeamPermissionCheck
} from './users-page.types';

export function isTeamOwner(roleCode: string | null | undefined): boolean {
  return roleCode === 'OWNER';
}

export function assignableTeamRoles(
  roles: readonly RoleDefinition[],
  hasPermission: TeamPermissionCheck,
  owner = false
): RoleDefinition[] {
  return roles.filter((role) =>
    !role.isOwner
    && (owner || role.permissions.every((permission) => hasPermission(permission)))
  );
}

export function teamTransferCandidates(
  members: readonly TeamMember[]
): TeamMember[] {
  return members.filter((member) =>
    member.isActive && member.roleCode !== 'OWNER'
  );
}

export function activeTeamSchedules(
  schedules: readonly AccessSchedule[]
): AccessSchedule[] {
  return schedules.filter((schedule) => schedule.isActive);
}

export function canEditTeamMember(
  member: TeamMember,
  canManage: boolean,
  currentMembershipId: string | undefined
): boolean {
  return canManage
    && member.roleCode !== 'OWNER'
    && member.id !== currentMembershipId;
}

export function canResetTeamMemberPassword(
  member: TeamMember,
  currentMembershipId: string | undefined,
  hasPermission: TeamPermissionCheck,
  hasRolePermission: TeamPermissionCheck = hasPermission
): boolean {
  return hasPermission('team.password.reset')
    && member.roleCode !== 'OWNER'
    && member.id !== currentMembershipId
    && member.isActive
    && (member.effectivePermissions ?? member.permissions).every(hasRolePermission);
}

export function canResetTeamMemberMfa(
  member: TeamMember,
  currentMembershipId: string | undefined,
  owner: boolean,
  hasPermission: TeamPermissionCheck
): boolean {
  return member.mfaEnabled
    && hasPermission('users.mfa.reset')
    && member.id !== currentMembershipId
    && (owner || member.roleCode !== 'OWNER');
}

export function canSaveTeamMemberBranches(
  state: TeamBranchSaveState
): boolean {
  return state.hasMember
    && state.canAssignBranches
    && state.branchIds.length > 0
    && Boolean(state.primaryBranchId)
    && state.reason.trim().length >= REASON_MIN_LENGTH
    && !state.saving;
}

/** Mismo formato que valida el backend; la unicidad la decide el servidor. */
export const CASHIER_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,18}[A-Z0-9]$/;

/** Normaliza como el backend: sin espacios exteriores y en mayúsculas. */
export function normalizeCashierCode(code: string): string {
  return code.trim().toUpperCase();
}

/**
 * Valida el código administrativo del cajero antes de enviarlo. Identifica a
 * la persona; no es un consecutivo ni numera operaciones de caja.
 */
export function cashierCodeError(code: string, reason: string): string {
  if (!CASHIER_CODE_PATTERN.test(normalizeCashierCode(code))) {
    return 'Usa de 2 a 20 letras, números, guiones o subrayados, '
      + 'sin empezar ni terminar en separador.';
  }
  if (reason.trim().length < REASON_MIN_LENGTH) {
    return `Explica el motivo del cambio con al menos ${REASON_MIN_LENGTH} caracteres.`;
  }
  return '';
}
