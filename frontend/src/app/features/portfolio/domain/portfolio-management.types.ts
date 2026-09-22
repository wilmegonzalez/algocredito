import type { PortfolioCriteria } from '../models/portfolio.models';

export type PortfolioAssignmentType =
  | 'USER'
  | 'TEAM'
  | 'BRANCH'
  | 'ROUTE'
  | 'CAMPAIGN';

export type PortfolioTargetType = 'TEAM' | 'ROUTE' | 'CAMPAIGN';

export interface PortfolioTargetDraft {
  type: PortfolioTargetType;
  name: string;
  code: string;
  memberIds: string[];
}

export interface PortfolioAssignmentReadiness {
  assignmentType: PortfolioAssignmentType;
  assignmentTargetId: string;
  responsibleUserId: string;
  startsOn: string;
  assignmentReason: string;
}

export interface PortfolioAssignmentInput
  extends PortfolioAssignmentReadiness {
  selectedSegmentId: string;
  selectedLoanIds: ReadonlySet<string>;
  criteria: PortfolioCriteria;
  endsOn: string;
}

export interface PortfolioAssignmentPayload extends Record<string, unknown> {
  segmentId: string | null;
  selectionMode: 'SELECTED' | 'FILTER';
  criteria: PortfolioCriteria;
  loanIds: string[];
  assignmentType: PortfolioAssignmentType;
  responsibleUserId: string;
  targetId: string | null;
  branchId: string | null;
  startsOn: string;
  endsOn: string | null;
  reason: string;
  idempotencyKey: string;
}

export interface PortfolioSegmentCreatePayload {
  name: string;
  description: string;
  criteria: PortfolioCriteria;
}

export interface PortfolioTargetCreatePayload extends Record<string, unknown> {
  targetType: PortfolioTargetType;
  code: string;
  name: string;
  description: string;
  memberIds: string[];
}
