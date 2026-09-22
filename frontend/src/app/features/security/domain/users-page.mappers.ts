import type { AuthSession } from '../../auth/models/auth.models';
import type { Branch } from '../../organization/models/organization.models';
import type { TeamMember } from '../models/security.models';
import { mergeTeamMember } from './users-page.operational';
import type {
  TeamBranchAssignment,
  TeamBranchSelection,
  TeamBranchUpdatePayload,
  TeamMfaResetForm,
  TeamMfaResetPayload
} from './users-page.types';

export function activeTeamBranches(branches: readonly Branch[]): Branch[] {
  return branches.filter((branch) => branch.status === 'ACTIVE');
}

export function teamBranchSelection(
  assignments: readonly TeamBranchAssignment[]
): TeamBranchSelection {
  const activeAssignments = assignments.filter((item) => !item.revokedAt);
  const branchIds = activeAssignments.map((item) => item.branchId);
  const primaryBranchId = activeAssignments.find((item) => item.isPrimary)?.branchId
    ?? branchIds[0]
    ?? '';
  return { branchIds, primaryBranchId };
}

export function toggleTeamBranchSelection(
  branchIds: readonly string[],
  primaryBranchId: string,
  branchId: string,
  checked: boolean
): TeamBranchSelection {
  const nextBranchIds = checked
    ? [...new Set([...branchIds, branchId])]
    : branchIds.filter((id) => id !== branchId);
  return {
    branchIds: nextBranchIds,
    primaryBranchId: nextBranchIds.includes(primaryBranchId)
      ? primaryBranchId
      : nextBranchIds[0] ?? ''
  };
}

/**
 * Mueve al usuario a otra sucursal principal: es la acción que responde a
 * "cambiar la sucursal a la que pertenece un usuario". Sustituye solo la
 * principal anterior; cualquier acceso adicional que ya tuviera a otras
 * sucursales se conserva intacto, porque eso es una decisión aparte.
 */
export function changeTeamPrimaryBranch(
  branchIds: readonly string[],
  previousPrimaryBranchId: string,
  branchId: string
): TeamBranchSelection {
  const withoutPreviousPrimary = branchIds.filter(
    (id) => id !== previousPrimaryBranchId
  );
  return {
    branchIds: [...new Set([branchId, ...withoutPreviousPrimary])],
    primaryBranchId: branchId
  };
}

export function teamBranchUpdatePayload(
  branchIds: readonly string[],
  primaryBranchId: string,
  reason: string
): TeamBranchUpdatePayload {
  return {
    branchIds: [...branchIds],
    primaryBranchId,
    reason: reason.trim()
  };
}

export function teamMfaResetPayload(
  form: TeamMfaResetForm
): TeamMfaResetPayload {
  return {
    reason: form.reason,
    currentPassword: form.currentPassword,
    ...(form.code ? { code: form.code } : {})
  };
}

export function disableTeamMemberMfa(
  members: readonly TeamMember[],
  membershipId: string
): TeamMember[] {
  return members.map((member) => member.id === membershipId
    ? { ...member, mfaEnabled: false }
    : member);
}

export function updateTeamMemberPasswordRequirement(
  members: readonly TeamMember[],
  membershipId: string,
  mustChangePassword: boolean
): TeamMember[] {
  return members.map((member) => member.id === membershipId
    ? { ...member, mustChangePassword }
    : member);
}

/**
 * Sustituye la fila editada por la que devolvió el backend.
 *
 * El guardado responde con la **fila canónica completa**, la misma que sirve
 * el listado, así que sucursales, funciones operativas, roles, estado de
 * Caja y secuencias siguen visibles sin recargar. Aun así se fusiona campo a
 * campo: si algún día una respuesta llega sin un campo opcional, se conserva
 * el valor que ya estaba en pantalla en vez de vaciarlo.
 */
export function replaceTeamMember(
  members: readonly TeamMember[],
  updated: TeamMember
): TeamMember[] {
  return members.map((member) => member.id === updated.id
    ? mergeTeamMember(member, updated)
    : member);
}

export function revokeTeamSession(
  sessions: readonly AuthSession[],
  sessionId: string
): AuthSession[] {
  return sessions.map((session) => session.id === sessionId
    ? { ...session, status: 'REVOKED' }
    : session);
}
