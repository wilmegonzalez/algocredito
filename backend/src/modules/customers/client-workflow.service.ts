import { resolveClientScope } from '../../core/security/client-access.js';

export const CLIENT_APPROVAL_STATUSES = [
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'RETURNED_FOR_CORRECTION'
] as const;

export type ClientApprovalStatus = (typeof CLIENT_APPROVAL_STATUSES)[number];
export type ClientReviewAction = 'APPROVE' | 'REJECT' | 'RETURN';

export function initialClientApproval(
  isOwner: boolean,
  policy: {
    requireClientApproval: boolean;
    ownerAutoApproveClients: boolean;
  } = {
    requireClientApproval: true,
    ownerAutoApproveClients: true
  }
): {
  approvalStatus: ClientApprovalStatus;
  operationalStatus: 'ACTIVE' | 'INACTIVE';
  auditAction: 'CLIENT_AUTO_APPROVED' | 'CLIENT_SUBMITTED_FOR_APPROVAL';
} {
  const automaticallyApproved = !policy.requireClientApproval
    || (isOwner && policy.ownerAutoApproveClients);
  return automaticallyApproved
    ? {
      approvalStatus: 'APPROVED',
      operationalStatus: 'ACTIVE',
      auditAction: 'CLIENT_AUTO_APPROVED'
    }
    : {
      approvalStatus: 'PENDING_APPROVAL',
      operationalStatus: 'INACTIVE',
      auditAction: 'CLIENT_SUBMITTED_FOR_APPROVAL'
    };
}

export function canReviewClient(input: {
  isOwner: boolean;
  hasApprovalPermission: boolean;
  actorUserId: string;
  createdByUserId: string;
}): boolean {
  if (input.isOwner) return true;
  return input.hasApprovalPermission
    && input.actorUserId !== input.createdByUserId;
}

export function nextClientApprovalStatus(
  current: ClientApprovalStatus,
  action: ClientReviewAction
): ClientApprovalStatus | null {
  if (current === 'APPROVED' || current === 'REJECTED') return null;
  if (current === 'RETURNED_FOR_CORRECTION' && action === 'RETURN') return null;
  if (action === 'APPROVE') return 'APPROVED';
  if (action === 'REJECT') return 'REJECTED';
  if (action === 'RETURN') return 'RETURNED_FOR_CORRECTION';
  return null;
}

export function reopenedClientStatus(
  current: ClientApprovalStatus
): {
  approvalStatus: 'PENDING_APPROVAL';
  operationalStatus: 'INACTIVE';
} | null {
  return current === 'REJECTED'
    ? {
      approvalStatus: 'PENDING_APPROVAL',
      operationalStatus: 'INACTIVE'
    }
    : null;
}

export function isClientEligibleForLoan(
  operationalStatus: string,
  approvalStatus: ClientApprovalStatus
): boolean {
  return operationalStatus === 'ACTIVE' && approvalStatus === 'APPROVED';
}

export function hasAssignedPortfolioScope(
  permissions: readonly string[],
  explicitlyAssigned = false
): boolean {
  return explicitlyAssigned || permissions.includes('portfolio.assigned')
    || resolveClientScope(permissions) === 'own'
    || resolveClientScope(permissions) === 'portfolio';
}

export function canAccessAssignedRecord(input: {
  authenticatedTenantId: string;
  recordTenantId: string;
  actorUserId: string;
  assignedUserId?: string | null;
  assignedOnly: boolean;
}): boolean {
  if (input.authenticatedTenantId !== input.recordTenantId) return false;
  return !input.assignedOnly || input.assignedUserId === input.actorUserId;
}
