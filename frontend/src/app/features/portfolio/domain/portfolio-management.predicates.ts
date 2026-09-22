import type { PortfolioSelectionItem } from '../models/portfolio.models';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type { PortfolioAssignmentReadiness } from './portfolio-management.types';

export function isPortfolioPageSelected(
  loans: readonly Pick<PortfolioSelectionItem, 'id'>[],
  selectedLoanIds: ReadonlySet<string>
): boolean {
  return loans.length > 0
    && loans.every((loan) => selectedLoanIds.has(loan.id));
}

export function isPortfolioAssignmentReady(
  assignment: PortfolioAssignmentReadiness
): boolean {
  return Boolean(
    assignment.responsibleUserId
    && assignment.assignmentReason.trim().length >= REASON_MIN_LENGTH
    && assignment.startsOn
    && (
      assignment.assignmentType === 'USER'
      || assignment.assignmentTargetId
    )
  );
}

export function isPortfolioAssignmentJobRunning(status: string): boolean {
  return status === 'PENDING' || status === 'PROCESSING';
}
