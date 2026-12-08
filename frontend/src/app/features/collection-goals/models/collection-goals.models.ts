export type CollectionGoalMetric =
  | 'TOTAL_COLLECTED'
  | 'PRINCIPAL_RECOVERED'
  | 'INTEREST_COLLECTED'
  | 'LATE_FEE_RECOVERED'
  | 'PAYMENT_COUNT'
  | 'LOANS_REGULARIZED'
  | 'CLIENTS_CONTACTED'
  | 'PROMISES_KEPT'
  | 'OVERDUE_PORTFOLIO_RECOVERED'
  | 'AGING_BALANCE_REDUCTION';

export type CollectionGoalScope =
  | 'ORGANIZATION'
  | 'BRANCH'
  | 'TEAM'
  | 'COLLECTOR'
  | 'USER'
  | 'SEGMENT'
  | 'PRODUCT'
  | 'GEOGRAPHY';

export interface CollectionGoalProgress {
  goalId: string;
  operationalDate: string;
  dateBasis?: string;
  metricType: CollectionGoalMetric;
  currency: string;
  targetValue: number;
  actualValue: number;
  percentage: number;
  remainingValue: number;
  totalDays?: number;
  elapsedDays?: number;
  daysRemaining?: number;
  dailyRequired?: number;
  dailyAchieved?: number;
  projectedValue?: number;
  paymentCount?: number;
  loanCount?: number;
  lastUpdatedAt?: string;
  formulaBasis?: {
    elapsedDays: string;
    remainingDays: string;
    dailyRequired: string;
    projection: string;
  };
  previousMonthValue?: number | null;
  previousMonthChangePercent?: number | null;
  trend?: 'UP' | 'DOWN' | 'STABLE' | 'NO_COMPARISON';
  breakdown: Array<{
    responsibleUserId: string | null;
    responsibleName: string;
    responsibleRoleName?: string | null;
    paymentCount?: number;
    loanCount?: number;
    actualValue: number;
  }>;
  adjustments: {
    latePostedAmount?: number;
    postCloseReversedAmount?: number;
    postCloseReversedPrincipal?: number;
    postCloseReversedInterest?: number;
    postCloseReversedLateFee?: number;
    outsidePeriodAmount?: number;
  };
  baseline?: Record<string, unknown>;
  history?: Array<{
    date: string;
    actualValue: string;
    targetValue: string;
    isFinal: boolean;
    calculatedAt: string;
  }>;
}

export interface CollectionGoal {
  id: string;
  name: string;
  month: string;
  currency: string;
  metricType: CollectionGoalMetric;
  targetValue: number | string;
  scopeType: CollectionGoalScope;
  scopeUserId: string | null;
  scopeTargetId: string | null;
  branchIds: string[];
  branchNames?: string[];
  segmentId: string | null;
  productId: string | null;
  geography: { province?: string; municipality?: string; sector?: string };
  metricConfig: { agingBucketCodes?: string[] };
  scopeSnapshot: Record<string, unknown>;
  startsOn: string;
  endsOn: string;
  status: 'DRAFT' | 'ACTIVE' | 'CLOSED' | 'CANCELED';
  observations: string | null;
  createdByName: string;
  scopeUserName?: string | null;
  scopeTargetName?: string | null;
  segmentName?: string | null;
  productName?: string | null;
  cancelReason?: string | null;
  progress: CollectionGoalProgress;
}

export interface CollectionGoalOptions {
  operationalDate: string;
  users: Array<{
    id: string;
    name: string;
    roleName: string;
    roleCode: string;
    canCollect?: boolean;
  }>;
  targets: Array<{
    id: string;
    name: string;
    targetType: 'TEAM';
  }>;
  branches: Array<{
    id: string;
    code: string;
    name: string;
    isMain: boolean;
  }>;
  segments: Array<{
    id: string;
    name: string;
    criteria: Record<string, unknown>;
  }>;
  products: Array<{ id: string; name: string }>;
  agingBuckets: Array<{ code: string; name: string }>;
  currencies: string[];
}

export interface CollectionGoalsResponse {
  operationalDate: string;
  items: CollectionGoal[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CollectionGoalPaymentDetail {
  paymentId: string;
  receiptNumber: string;
  operationalDate: string;
  paymentDate: string;
  loanId: string;
  loanNumber: string;
  clientId: string;
  clientName: string;
  documentNumber?: string | null;
  amount: string;
  currency: string;
  channel: string;
  paymentType: string;
  classification?: string | null;
  status: 'CONFIRMED' | 'VOIDED';
  paymentStatus: 'CONFIRMED' | 'VOIDED';
  reference?: string | null;
  notes?: string | null;
  principal: string;
  interest: string;
  lateFee: string;
  charges: string;
  other: string;
  collectedByName?: string | null;
  recordedByName?: string | null;
  responsibleName?: string | null;
  attributedToName?: string | null;
  attributedRoleName?: string | null;
  attributionSource: string;
  attributionReason: string;
  voidedAt?: string | null;
  voidReason?: string | null;
  included: boolean;
  inclusionReason: string;
}

export interface CollectionGoalDetailsResponse {
  goal: {
    id: string;
    name: string;
    metricType: CollectionGoalMetric;
    currency: string;
    startsOn: string;
    endsOn: string;
  };
  items: CollectionGoalPaymentDetail[];
  summary: {
    includedAmount: string;
    metricValue: string;
    includedPaymentCount: number;
    includedLoanCount: number;
    responsibleCount: number;
    unassignedPaymentCount: number;
    reversedAmount: string;
  };
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
