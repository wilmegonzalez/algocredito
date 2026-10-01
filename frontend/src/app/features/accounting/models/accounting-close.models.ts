/** Cierre anual, adopción, conciliación, salud y retención (144). */

export type Severity = 'OK' | 'WARNING' | 'ERROR';
export type AdoptionStrategy = 'OPENING_BALANCE_DATE' | 'HISTORICAL_REPLAY';

export interface CloseBlocker { code: string; message: string; details?: unknown }

export interface YearEndSettings { resultAccountId: string; retainedEarningsAccountId: string; updatedAt?: string }

export interface FiscalYearClose {
  id: string; fiscalYear: number; currency: string; periodStart: string; periodEnd: string; transferDate: string;
  incomeTotal: string; expenseTotal: string; resultAmount: string; status: 'CLOSED' | 'REVERSED';
  reason: string; closedAt: string; reversedAt: string | null; reversalReason: string | null;
}

export interface YearEndOverview {
  settings: YearEndSettings | null; closes: FiscalYearClose[]; fiscalYearStartMonth: number; baseCurrency: string; today: string;
}

export interface YearClosePreview {
  fiscalYear: number; currency: string; periodStart: string; periodEnd: string; transferDate: string;
  settings: YearEndSettings | null; periods: Array<{ id: string; periodStart: string; periodEnd: string; status: string }>;
  blockers: CloseBlocker[]; canClose: boolean; incomeTotal: string; expenseTotal: string; result: string; closingLines: number;
  resultByBranch: Array<{ branchId: string; result: string }>;
}

export interface IntegrityCheck { code: string; count: number; blocks: AdoptionStrategy[]; description: string; samples?: string[] }

export interface IntegrityReport {
  strategy: AdoptionStrategy; cutoverDate: string; currency: string; checkedAt: string; checks: IntegrityCheck[];
  blocking: string[]; passed: boolean;
}

export interface AdoptionLine {
  lineNumber: number; kind: 'LOAN_POSITION' | 'CASH_CUSTODY' | 'BANK_STATEMENT' | 'MANUAL' | 'EQUITY_OFFSET';
  accountId: string; accountCode?: string; accountName?: string; direction: 'DEBIT' | 'CREDIT'; amount: string;
  branchId: string; loanId: string | null; component: string | null; evidence: string;
}

export interface Adoption {
  id: string; strategy: AdoptionStrategy; currency: string; cutoverDate: string;
  status: 'DRAFT' | 'APPROVED' | 'COMPLETED' | 'CANCELED'; integrity: IntegrityReport; totals: Record<string, string | number>;
  progress: Record<string, unknown>; notes: string | null; preparedBy: string; preparedAt: string;
  approvedBy: string | null; approvedAt: string | null; completedAt: string | null; cancelReason: string | null;
  lines?: AdoptionLine[];
}

export interface AdoptionsOverview { baseCurrency: string; today: string; adoptions: Adoption[]; current: Adoption | null }

export interface ReconciliationSection { key: string; label: string; status: Severity; metric: string; details?: unknown }

export interface ReconciliationDashboard {
  asOf: string; status: Severity; sections: ReconciliationSection[]; runId?: string; runAt?: string;
}

export interface ReconciliationRun {
  id: string; asOf: string; status: Severity; runAt: string;
  summary: { status: Severity; sections: ReconciliationSection[] };
}

export interface AccountingHealth {
  status: Severity; checkedAt: string; lastPostingAt: string | null;
  checks: Array<{ key: string; status: Severity; detail: string }>;
}

export interface EntrySupport {
  id?: string; kind: string; reference: string; description: string; contentSha256?: string | null;
  createdAt?: string; derived?: boolean;
}

export interface EntryAudit {
  entry: Record<string, string | null> & { id: string };
  supports: EntrySupport[];
  trail: Array<{ action: string; entityType: string; entityId: string; createdAt: string; userName: string | null }>;
}

export interface RetentionClass {
  code: string; tableName: string; dateColumn: string; minimumYears: number; description: string;
  retentionYears: number; records: number; oldest: string | null; oldestRetainedUntil: string | null;
}

export interface RetentionOverview {
  policy: { retentionYears: number; legalBasis: string; updatedAt: string | null };
  classes: RetentionClass[]; purge: string;
}
