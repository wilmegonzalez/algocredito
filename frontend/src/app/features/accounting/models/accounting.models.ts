export type AccountingOperationType =
  | 'VAULT_FUNDING' | 'VAULT_WITHDRAWAL' | 'OFFICER_FUNDING' | 'CASHIER_FUNDING'
  | 'CASHIER_FUND_RETURN' | 'OFFICER_FUND_RETURN' | 'LOAN_PAYMENT'
  | 'LOAN_DISBURSEMENT' | 'CASH_INFLOW' | 'CASH_OUTFLOW' | 'CASH_TRANSFER'
  | 'OVERAGE' | 'SHORTAGE' | 'BANK_DEPOSIT' | 'BANK_WITHDRAWAL';

export type AccountingEntryOperationType =
  AccountingOperationType | 'CASHIER_CLOSURE' | 'VAULT_CLOSURE';

export type AccountingAccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export type AccountingNormalBalance = 'DEBIT' | 'CREDIT';

export interface AccountingAccount {
  id: string;
  code: string;
  name: string;
  accountType: AccountingAccountType;
  normalBalance: AccountingNormalBalance;
  description: string | null;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export type AccountingPeriodStatus = 'OPEN' | 'CLOSING' | 'CLOSED' | 'REOPENED';

export interface AccountingPeriod {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: AccountingPeriodStatus;
  closedByUserId: string | null;
  closedBy: string | null;
  closedAt: string | null;
  closedReason: string | null;
  reopenedAt: string | null;
  reopenedBy: string | null;
  reopenedReason: string | null;
  reopenCount: number;
  closingStartedAt: string | null;
}

/** Lo que impide (o avisa sobre) cerrar un período: lo calcula el backend. */
export interface AccountingPeriodBlocker {
  code: string;
  count: number;
  sample: string[];
  message: string;
}

export interface AccountingPeriodPreflight {
  periodId: string;
  periodStart: string;
  periodEnd: string;
  status: AccountingPeriodStatus;
  canClose: boolean;
  blockers: AccountingPeriodBlocker[];
  warnings: AccountingPeriodBlocker[];
  checkedAt: string;
}

export interface AccountingPeriodTransition {
  id: string;
  previousStatus: AccountingPeriodStatus;
  nextStatus: AccountingPeriodStatus;
  actorId: string;
  actorName: string | null;
  reason: string;
  createdAt: string;
}

export type AccountingControlStatus = 'OK' | 'PENDING_EVENTS' | 'ROLE_NOT_CONFIGURED' | 'MISMATCH';

export interface AccountingLoanReconciliationRow {
  branchId: string;
  branchName: string;
  currency: string;
  accountId: string | null;
  accountCode: string | null;
  subledgerBalance: string;
  ledgerBalance: string;
  pendingEvents: number;
  difference: string;
  matches: boolean;
}

export interface AccountingLoanReconciliation {
  branches: AccountingLoanReconciliationRow[];
  totals: Array<{
    currency: string; subledgerBalance: string; ledgerBalance: string; difference: string;
    pendingEvents: number; matches: boolean;
  }>;
  exceptions: Array<{ currency: string; difference: string; pendingEvents: number; reason: string }>;
}

export interface AccountingCashReconciliationRow {
  branchId: string;
  branchName: string;
  currency: string;
  custody: 'VAULT' | 'CASHIER' | 'OFFICER';
  accountId: string | null;
  accountCode: string | null;
  subledgerBalance: string;
  ledgerBalance: string;
  pendingEvents: number;
  difference: string;
  status: AccountingControlStatus;
}

export interface AccountingCashReconciliation {
  cashModuleEnabled: boolean;
  custodies: AccountingCashReconciliationRow[];
  totals: Array<{ currency: string; subledgerBalance: string; ledgerBalance: string; difference: string; matches: boolean }>;
  exceptions: AccountingCashReconciliationRow[];
}

export interface AccountingTrialBalanceRow {
  accountId: string;
  accountCode: string;
  accountName: string;
  accountType: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  currency: string;
  openingBalance: string;
  periodDebits: string;
  periodCredits: string;
  closingBalance: string;
}

export interface AccountingTrialBalance {
  from: string;
  to: string;
  accounts: AccountingTrialBalanceRow[];
  totals: Array<{
    currency: string; periodDebits: string; periodCredits: string; openingBalance: string;
    closingBalance: string; balanced: boolean; interbranchPosition: string;
  }>;
}

export type AccountingAccountRole =
  | 'LOAN_PRINCIPAL_RECEIVABLE' | 'INTEREST_INCOME' | 'LATE_FEE_INCOME'
  | 'OTHER_CHARGE_INCOME' | 'PAYMENT_CASH_CONTROL' | 'PAYMENT_BANK_CONTROL'
  | 'PAYMENT_CARD_CONTROL'
  | 'WORKOUT_CAPITALIZATION'
  | 'WORKOUT_PRINCIPAL_WRITEDOWN'
  | 'PAYROLL_EXPENSE'
  | 'PAYROLL_NET_PAYABLE'
  | 'PAYROLL_DEDUCTIONS_PAYABLE'
  | 'EMPLOYEE_ADVANCES_RECEIVABLE';

export const ACCOUNTING_ACCOUNT_ROLES: readonly AccountingAccountRole[] = [
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
  'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION',
  'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE',
  'PAYROLL_NET_PAYABLE',
  'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE'
];

/** Qué cuenta representa cada componente del reparto de un cobro y cada medio de cobro. */
export interface AccountingAccountRoleMapping {
  id: string;
  branchId: string | null;
  branchName: string | null;
  roleCode: AccountingAccountRole;
  currency: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  status: 'ACTIVE' | 'INACTIVE';
  changeReason: string;
  createdAt: string;
}

export interface AccountingMapping {
  id: string;
  branchId: string | null;
  branchName: string | null;
  operationType: AccountingOperationType;
  currency: string;
  debitAccountId: string;
  debitAccountCode: string;
  debitAccountName: string;
  creditAccountId: string;
  creditAccountCode: string;
  creditAccountName: string;
  status: 'ACTIVE' | 'INACTIVE';
  changeReason: string;
  createdAt: string;
}

export interface AccountingEntry {
  id: string;
  branchId: string;
  branchName: string;
  entryKind: 'POSTING' | 'CHECKPOINT';
  operationType: AccountingEntryOperationType;
  sourceType: string;
  sourceId: string;
  currency: string;
  operationalDate: string;
  amount: string;
  description: string;
  status: 'POSTED' | 'REVERSED';
  idempotencyKey: string;
  reversalOfEntryId: string | null;
  reversedByEntryId: string | null;
  exportBatchId: string | null;
  exportedAt: string | null;
  createdByUserId: string;
  createdBy: string;
  createdAt: string;
}

export interface AccountingEntryLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
}

export interface AccountingEntryDetail extends AccountingEntry {
  lines: AccountingEntryLine[];
}

export interface AccountingUnmappedOperation {
  id: string;
  branchId: string;
  branchName: string;
  operationType: AccountingOperationType;
  sourceType: string;
  sourceId: string;
  currency: string;
  amount: string;
  operationalDate: string;
  description: string;
  status: 'PENDING' | 'RESOLVED';
  resolvedEntryId: string | null;
  createdAt: string;
}

export interface AccountingUnaccountedOperation {
  sourceType: string;
  sourceId: string;
  businessStatus: string;
  branchId: string | null;
  currency: string;
  amount: string;
  operationalDate: string;
  eventId: string | null;
  eventStatus: string | null;
  expectedStatuses: string[];
  problem: 'MISSING_EVENT' | 'UNEXPECTED_STATUS';
}

export interface AccountingReconciliation {
  vaultBalance: string;
  ledgerBalance: string;
  accountCode: string | null;
  matches: boolean;
}

/**
 * Semántica del resumen (122/124): el reverso no es actividad nueva, y las
 * cifras de un período no se reescriben.
 *
 *   activityInPeriod    asientos originales fechados en el rango (estable:
 *                       un reverso posterior no la cambia);
 *   reversalsInPeriod   reversos asentados en el rango (estable);
 *   subsequentReversals actividad del rango reversada por asientos fechados
 *                       DESPUÉS del rango (información, no reescritura);
 *   currentNetEffect    lo vigente hoy (= netEffect);
 *   grossPostings / reversals / reversedAmount / netEffect se conservan.
 */
export interface AccountingReportRow {
  label: string;
  currency: string;
  entries: number;
  effectiveEntries: number;
  reversalEntries: number;
  grossPostings: string;
  activityInPeriod: string;
  reversalsInPeriod: string;
  reversals: string;
  reversedAmount: string;
  subsequentReversals: string;
  netEffect: string;
  currentNetEffect: string;
  total: string;
}

export interface AccountingReport {
  from: string;
  to: string;
  groupBy: 'BRANCH' | 'OPERATION_TYPE' | 'CURRENCY';
  rows: AccountingReportRow[];
}

export interface AccountingExportBatch {
  id: string;
  branchId: string | null;
  branchName: string | null;
  format: 'CSV' | 'JSON';
  fromDate: string;
  toDate: string;
  currency: string | null;
  entryCount: number;
  totalDebit: string;
  totalCredit: string;
  requestedByUserId: string;
  requestedBy: string;
  requestedAt: string;
}
