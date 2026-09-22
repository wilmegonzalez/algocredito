export interface PortfolioAgingBucket {
  id?: string;
  code: string;
  name: string;
  minDays: number;
  maxDays: number | null;
  sortOrder: number;
  isActive?: boolean;
  updatedAt?: string;
}

export interface PortfolioAgingMetric {
  currency: string;
  bucketCode: string;
  bucketName: string;
  minDays: number;
  maxDays: number | null;
  sortOrder: number;
  loanCount: number;
  clientCount: number;
  principalBalance: number;
  overdueAmount: number;
  overdueInterest: number;
  lateFeeAmount: number;
  totalOutstanding: number;
  averageDaysOverdue: number;
  activePromises: number;
  brokenPromises: number;
  portfolioPercentage: number;
}

export interface PortfolioAgingSummary {
  organization: { name: string; timezone: string; operationalDate: string };
  operationalDate: string;
  dateBasis: string;
  buckets: PortfolioAgingBucket[];
  currencies: PortfolioAgingMetric[];
  capabilities: {
    products: boolean;
    collectors: boolean;
    geography: boolean;
    guarantees: boolean;
    branches: boolean;
  };
}

export interface PortfolioAgingLoan {
  id: string;
  loanNumber: string;
  clientId: string;
  clientName: string;
  documentNumber?: string;
  phone?: string;
  email?: string;
  address?: string;
  productId?: string;
  productName?: string;
  collectorId?: string;
  collectorName?: string;
  originBranchId?: string;
  servicingBranchId?: string;
  currency: string;
  loanStatus: string;
  oldestPendingDueDate?: string;
  daysOverdue: number;
  principalBalance: number;
  overdueAmount: number;
  overdueInterest: number;
  overdueCharges: number;
  lateFeeAmount: number;
  totalOutstanding: number;
  activePromises: number;
  brokenPromises: number;
  collectionStatus: string;
  guaranteeTypes: string[];
  bucketCode: string;
  bucketName: string;
}

export interface PortfolioAgingLoansResponse {
  operationalDate: string;
  items: PortfolioAgingLoan[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface PortfolioAgingHistory {
  operationalDate: string;
  currency: string | null;
  months: number;
  series: Array<{
    date: string;
    currency: string;
    bucketCode: string;
    bucketName: string;
    loanCount: number;
    clientCount: number;
    principalBalance: number;
    overdueAmount: number;
    totalOutstanding: number;
  }>;
  migrations: Array<{
    date: string;
    currency: string;
    fromBucketCode: string;
    fromBucketName: string;
    toBucketCode: string;
    toBucketName: string;
    loanCount: number;
    regularizedLoans: number;
  }>;
  recovery: Array<{
    month: string;
    currency: string;
    recoveredPrincipal: number;
    recoveredInterest: number;
    recoveredLateFee: number;
    recoveredCharges: number;
  }>;
}

export type PortfolioRateWeightingBasis =
  | 'OUTSTANDING_PRINCIPAL'
  | 'ORIGINAL_DISBURSED';

export interface PortfolioRateFilters {
  weightingBasis: PortfolioRateWeightingBasis;
  includePaid: boolean;
  currency: string;
  productId: string;
  collectorId: string;
  status: string;
  riskLevel: string;
  agingBucketCode: string;
  guaranteeType: string;
  disbursedFrom: string;
  disbursedTo: string;
  branchId: string;
  segmentId: string;
}

export interface PortfolioRateOptions {
  products: Array<{ id: string; name: string }>;
  collectors: Array<{ id: string; name: string }>;
  branches: Array<{ id: string; name: string }>;
  segments: Array<{ id: string; name: string }>;
  agingBuckets: Array<{ code: string; name: string }>;
  currencies: string[];
  guaranteeTypes: string[];
}

export interface PortfolioRateGroup {
  currency: string;
  calculationMethod: string;
  rateType: string;
  rateBasis: string;
  ratePeriodicity: string;
  dayCountBasis: string;
  weightedRate: number;
  simpleRate: number;
  weightTotal: number;
  principalBalance: number;
  loanCount: number;
}

export interface PortfolioRateSummary {
  organization: { name: string; currency: string; timezone: string };
  operationalDate: string;
  weightingBasis: PortfolioRateWeightingBasis;
  includePaid: boolean;
  explanation: string;
  comparability: string;
  historicalPaidRule: string;
  segmentCohortBasis: string | null;
  groups: PortfolioRateGroup[];
  distribution: Array<{
    currency: string;
    calculationMethod: string;
    rateBasis: string;
    dayCountBasis: string;
    rateFrom: number;
    rateTo: number;
    loanCount: number;
    weightTotal: number;
  }>;
  exclusions: Array<{
    reason: string;
    currency: string;
    loanCount: number;
    principalBalance: number;
  }>;
  excludedLoans: Array<{
    id: string;
    loanNumber: string;
    currency: string;
    status: string;
    principalBalance: number;
    annualInterestRate: number;
    reason: string;
  }>;
}

export interface PortfolioRateHistory {
  operationalDate: string;
  weightingBasis: PortfolioRateWeightingBasis;
  months: number;
  segmentCohortBasis: string | null;
  series: Array<{
    month: string;
    currency: string;
    calculationMethod: string;
    rateBasis: string;
    dayCountBasis: string;
    weightedRate: number;
    simpleRate: number;
    weightTotal: number;
    loanCount: number;
  }>;
}

export interface PortfolioCriteria {
  search: string;
  originalAmountMin: number | null;
  originalAmountMax: number | null;
  principalBalanceMin: number | null;
  principalBalanceMax: number | null;
  overdueAmountMin: number | null;
  overdueAmountMax: number | null;
  agingBucketCodes: string[];
  productIds: string[];
  guaranteeTypes: string[];
  guaranteeMode: 'ANY' | 'WITH' | 'WITHOUT';
  collateralValueMin: number | null;
  collateralValueMax: number | null;
  balanceToCollateralRatioMin: number | null;
  balanceToCollateralRatioMax: number | null;
  province: string;
  municipality: string;
  sector: string;
  collectorIds: string[];
  loanStatuses: string[];
  riskLevels: string[];
  currencies: string[];
  disbursedFrom: string | null;
  disbursedTo: string | null;
  nextDueFrom: string | null;
  nextDueTo: string | null;
  promiseStatus: 'ANY' | 'NONE' | 'ACTIVE' | 'BROKEN';
  contactStatus: 'ANY' | 'NONE' | 'RECENT' | 'STALE';
  noManagementDays: number;
  branchId: string | null;
  routeId: string | null;
  campaignId: string | null;
}

export interface PortfolioSelectionItem {
  id: string;
  loanNumber: string;
  clientId: string;
  clientName: string;
  documentNumber?: string;
  productId?: string;
  productName?: string;
  originalAmount: number;
  principalBalance: number;
  overdueAmount: number;
  totalOutstanding: number;
  collateralValue: number;
  balanceToCollateralRatio: number | null;
  currency: string;
  loanStatus: string;
  riskLevel: string;
  agingBucketCode: string;
  agingBucketName: string;
  daysOverdue: number;
  disbursementDate: string;
  nextDueDate?: string;
  collectorId?: string;
  collectorName?: string;
  assignmentType?: string;
  targetId?: string;
  targetName?: string;
  guaranteeTypes: string[];
  province?: string;
  municipality?: string;
  sector?: string;
  activePromises: number;
  brokenPromises: number;
  lastManagementAt?: string;
}

export interface PortfolioPreviewResponse {
  operationalDate: string;
  items: PortfolioSelectionItem[];
  summary: Array<{
    currency: string;
    loanCount: number;
    clientCount: number;
    principalBalance: number;
    overdueAmount: number;
    totalOutstanding: number;
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface PortfolioSegment {
  id: string;
  name: string;
  description?: string;
  criteria: PortfolioCriteria;
  isActive: boolean;
  createdByName?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PortfolioTarget {
  id: string;
  targetType: 'TEAM' | 'ROUTE' | 'CAMPAIGN';
  code?: string;
  name: string;
  description?: string;
  isActive: boolean;
  members: Array<{
    id: string;
    name: string;
    email: string;
    memberRole: string;
  }>;
}

export interface PortfolioOptions {
  products: Array<{ id: string; name: string }>;
  agingBuckets: Array<{ code: string; name: string }>;
  guaranteeTypes: string[];
  users: Array<{
    id: string;
    name: string;
    email: string;
    roleName: string;
    roleCode: string;
  }>;
  targets: PortfolioTarget[];
  branches: Array<{
    id: string;
    code: string;
    name: string;
    isMain: boolean;
  }>;
  capabilities: {
    structuredGeography: boolean;
    branches: boolean;
    routes: boolean;
    campaigns: boolean;
    asynchronousAssignments: boolean;
    asynchronousExports: boolean;
  };
}

export interface PortfolioAssignmentJob {
  id: string;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
  totalCount: number;
  processedCount: number;
  failedCount: number;
  reused?: boolean;
  assignmentType?: string;
  responsibleUserId?: string;
  responsibleUserName?: string;
  targetId?: string;
  targetName?: string;
  startsOn?: string;
  endsOn?: string;
  reason?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export interface PortfolioAssignmentHistory {
  items: Array<{
    id: string;
    loanId: string;
    loanNumber: string;
    clientName: string;
    assignmentType: 'USER' | 'TEAM' | 'BRANCH' | 'ROUTE' | 'CAMPAIGN';
    responsibleUserId: string;
    responsibleUserName: string;
    previousResponsibleUserId?: string;
    previousResponsibleUserName?: string;
    targetId?: string;
    targetName?: string;
    startsOn: string;
    endsOn?: string;
    status: 'SCHEDULED' | 'ACTIVE' | 'ENDED' | 'CANCELED';
    reason: string;
    assignedByName: string;
    assignedAt: string;
    endReason?: string;
  }>;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
