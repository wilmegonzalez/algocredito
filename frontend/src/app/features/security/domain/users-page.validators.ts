import type {
  AccessSchedule,
  RoleDefinition,
  TeamMember
} from '../models/security.models';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type {
  TeamBranchSaveState,
  TeamPermissionCheck,
  TeamSequenceEditor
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
  hasPermission: TeamPermissionCheck
): boolean {
  return hasPermission('team.password.reset')
    && member.roleCode !== 'OWNER'
    && member.id !== currentMembershipId
    && member.isActive
    && member.permissions.every((permission) => hasPermission(permission));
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

/**
 * Valida un editor de secuencia antes de enviarlo. El próximo número solo
 * puede adelantarse: retroceder reemitiría recibos ya entregados, y el
 * backend lo rechazaría igual.
 */
export function sequenceEditorError(
  editor: TeamSequenceEditor,
  reason: string
): string {
  const prefix = editor.prefix.trim().toUpperCase();
  if (!/^[A-Z0-9]{1,12}$/.test(prefix)) {
    return 'El prefijo admite entre 1 y 12 letras o números, sin espacios.';
  }
  if (!Number.isInteger(Number(editor.nextValue)) || Number(editor.nextValue) < 1) {
    return 'El próximo número debe ser un entero mayor o igual a 1.';
  }
  if (Number(editor.nextValue) < editor.minimumValue) {
    return `El próximo número no puede bajar de ${editor.minimumValue}: `
      + 'reutilizaría recibos ya emitidos.';
  }
  if (reason.trim().length < REASON_MIN_LENGTH) {
    return `Explica el motivo del cambio con al menos ${REASON_MIN_LENGTH} caracteres.`;
  }
  return '';
}
