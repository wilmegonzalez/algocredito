import type {
  PortfolioSegment,
  PortfolioSelectionItem,
  PortfolioTarget
} from '../models/portfolio.models';
import { isPortfolioPageSelected } from './portfolio-management.predicates';
import type {
  PortfolioAssignmentInput,
  PortfolioAssignmentPayload,
  PortfolioSegmentCreatePayload,
  PortfolioTargetCreatePayload,
  PortfolioTargetDraft
} from './portfolio-management.types';

export function appendPortfolioSegment(
  segments: readonly PortfolioSegment[],
  segment: PortfolioSegment
): PortfolioSegment[] {
  return [...segments, segment].sort(
    (left, right) => left.name.localeCompare(right.name)
  );
}

export function portfolioTargetsByType(
  targets: readonly PortfolioTarget[],
  type: string
): PortfolioTarget[] {
  return targets.filter((target) => target.targetType === type);
}

export function togglePortfolioLoanSelection(
  selectedLoanIds: ReadonlySet<string>,
  loanId: string
): Set<string> {
  const next = new Set(selectedLoanIds);
  if (next.has(loanId)) next.delete(loanId);
  else next.add(loanId);
  return next;
}

export function togglePortfolioPageSelection(
  selectedLoanIds: ReadonlySet<string>,
  loans: readonly Pick<PortfolioSelectionItem, 'id'>[]
): Set<string> {
  const next = new Set(selectedLoanIds);
  if (isPortfolioPageSelected(loans, selectedLoanIds)) {
    loans.forEach((loan) => next.delete(loan.id));
  } else {
    loans.forEach((loan) => next.add(loan.id));
  }
  return next;
}

export function portfolioSegmentCreatePayload(
  name: string,
  criteria: PortfolioSegmentCreatePayload['criteria']
): PortfolioSegmentCreatePayload {
  return { name: name.trim(), description: '', criteria };
}

export function portfolioTargetCreatePayload(
  draft: PortfolioTargetDraft
): PortfolioTargetCreatePayload {
  return {
    targetType: draft.type,
    code: draft.code,
    name: draft.name.trim(),
    description: '',
    memberIds: draft.memberIds
  };
}

export function portfolioAssignmentPayload(
  assignment: PortfolioAssignmentInput,
  idempotencyKey: string
): PortfolioAssignmentPayload {
  const loanIds = [...assignment.selectedLoanIds];
  return {
    segmentId: assignment.selectedSegmentId || null,
    selectionMode: loanIds.length ? 'SELECTED' : 'FILTER',
    criteria: assignment.criteria,
    loanIds,
    assignmentType: assignment.assignmentType,
    responsibleUserId: assignment.responsibleUserId,
    targetId: ['USER', 'BRANCH'].includes(assignment.assignmentType)
      ? null
      : assignment.assignmentTargetId,
    branchId: assignment.assignmentType === 'BRANCH'
      ? assignment.assignmentTargetId
      : null,
    startsOn: assignment.startsOn,
    endsOn: assignment.endsOn || null,
    reason: assignment.assignmentReason.trim(),
    idempotencyKey
  };
}
