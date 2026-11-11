export type AccountingOperationType =
  | 'VAULT_FUNDING' | 'VAULT_WITHDRAWAL' | 'OFFICER_FUNDING' | 'CASHIER_FUNDING'
  | 'CASHIER_FUND_RETURN' | 'OFFICER_FUND_RETURN' | 'LOAN_PAYMENT'
  | 'LOAN_DISBURSEMENT' | 'CASH_INFLOW' | 'CASH_OUTFLOW' | 'CASH_TRANSFER'
  | 'OVERAGE' | 'SHORTAGE' | 'BANK_DEPOSIT' | 'BANK_WITHDRAWAL';

export type AccountingEntryOperationType =
  AccountingOperationType | 'CASHIER_CLOSURE' | 'VAULT_CLOSURE'
  | 'OPERATIONAL_EXPENSE' | 'OPERATIONAL_EXPENSE_PAYMENT' | 'PAYROLL_PAYMENT';

export type AccountingAccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export type AccountingNormalBalance = 'DEBIT' | 'CREDIT';

export type AccountingProfile = 'RD_LENDING_SME' | 'RD_SB_SUPERVISED' | 'CUSTOM';
export type AccountingFramework = 'IFRS_FOR_SMES' | 'IFRS' | 'OTHER';

/**
 * Cuenta del plan (138). `accountClass`/`normalSide`/`isPostable` son los
 * nombres del plan de cuentas; `accountType`/`normalBalance`/`allowsPosting`
 * los de siempre, que el backend sigue enviando con el mismo valor.
 */
export interface AccountingAccount {
  id: string;
  code: string;
  name: string;
  accountType: AccountingAccountType;
  accountClass?: AccountingAccountType;
  normalBalance: AccountingNormalBalance;
  normalSide?: AccountingNormalBalance;
  description: string | null;
  isActive: boolean;
  allowsPosting?: boolean;
  isPostable?: boolean;
  isSystem?: boolean;
  controlledBy?: string | null;
  parentId?: string | null;
  level?: number;
  accountingProfile?: AccountingProfile;
  currencyRestriction?: string | null;
  hasChildren?: boolean;
  hasMovements?: boolean;
  hasConfiguration?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AccountingSettings {
  accountingProfile: AccountingProfile;
  templateEdition: string | null;
  baseCurrency: string;
  fiscalYearStartMonth: number;
  accountingFramework: AccountingFramework;
  accountingFrameworkEdition: string;
  timezone: string;
  initializedAt: string | null;
  updatedAt: string;
  hasEntries: boolean;
}

export interface AccountingChartTemplate {
  profile: AccountingProfile;
  edition: string;
  name: string;
  description: string;
  defaultFramework: AccountingFramework;
  defaultFrameworkEdition: string;
  defaultBaseCurrency: string;
  status: 'ACTIVE' | 'RETIRED';
  accountCount: number;
}

export interface AccountingSettingsView {
  initialized: boolean;
  settings: AccountingSettings | null;
  templates: AccountingChartTemplate[];
  profiles: Array<{ profile: AccountingProfile; label: string; available: boolean }>;
}

export type AccountingPeriodStatus = 'OPEN' | 'SOFT_CLOSED' | 'CLOSING' | 'CLOSED' | 'REOPENED';

export interface AccountingPeriod {
  id: string;
  periodStart: string;
  periodEnd: string;
  status: AccountingPeriodStatus;
  /** 139: ejercicio al que pertenece el mes. */
  fiscalYear?: number;
  // C-12: lo siguiente solo llega con acceso a todas las sucursales.
  closedByUserId?: string | null;
  closedBy?: string | null;
  closedAt?: string | null;
  closedReason?: string | null;
  reopenedAt?: string | null;
  reopenedBy?: string | null;
  reopenedReason?: string | null;
  reopenCount?: number;
  closingStartedAt?: string | null;
  softClosedBy?: string | null;
  softClosedAt?: string | null;
  softClosedReason?: string | null;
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

export interface AccountingBankAccount {
  id: string; branchId: string; name: string; currency: string;
  glAccountId: string; glAccountCode: string; isActive: boolean;
}

export interface AccountingOperationalExpense {
  id: string; branchId: string; businessDate: string; description: string;
  currency: string; baseAmount: string; taxAmount: string;
  withholdingAmount: string; amountDue: string; status: 'PENDING' | 'PAID';
  journalEntryId?: string | null; paymentId?: string | null;
}

export interface AccountingPayrollPayable {
  id:string; code:string; status:'APPROVED'|'CLOSED'; currency:string;
  payDate:string; branchId:string; netAmount:string; paymentId:string|null;
  accrualStatus:string|null;
}

export interface AccountingBankMovement {
  journalLineId: string; journalEntryId: string; entryNumber: number;
  operationalDate: string; sourceType: string; sourceId: string;
  debit: string; credit: string; branchId: string;
  bankDate: string | null; bankReference: string | null;
  matchedInReconciliationId: string | null;
}

export interface AccountingBankReconciliation {
  id: string; bankAccountId: string; bankName: string; branchId: string;
  currency: string; statementDate: string; statementBalance: string;
  glBalance: string; registeredMovements: number; reconciledMovements: number;
  unreconciledMovements: number; reconciledNet: string; difference: string;
  status: 'OPEN' | 'RECONCILED'; movements: AccountingBankMovement[];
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
  closingDebit?: string;
  closingCredit?: string;
}

/** 139: la misma cifra acumulada por el árbol del plan de cuentas. */
export interface AccountingTrialBalanceNode extends AccountingTrialBalanceRow {
  parentId: string | null;
  level: number;
  isGroup: boolean;
  closingDebit: string;
  closingCredit: string;
}

export interface AccountingTrialBalance {
  from: string;
  to: string;
  accounts: AccountingTrialBalanceRow[];
  hierarchy?: AccountingTrialBalanceNode[];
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
  | 'EMPLOYEE_ADVANCES_RECEIVABLE'
  // 140: cartera devengada, provisión, castigo y cargos.
  | 'INTEREST_RECEIVABLE' | 'LATE_FEE_RECEIVABLE' | 'LOAN_FEE_RECEIVABLE' | 'LOAN_FEE_INCOME'
  | 'LOAN_FEE_DEFERRED_INCOME' | 'LOAN_FEE_PASS_THROUGH_PAYABLE' | 'LOAN_FEE_TAX_PAYABLE'
  | 'LOAN_FEE_COST_RECOVERY' | 'CREDIT_LOSS_EXPENSE' | 'CREDIT_LOSS_ALLOWANCE'
  | 'CHARGE_OFF_LOSS_EXPENSE' | 'CHARGED_OFF_RECOVERY_INCOME'
  // 163: pasivo de depósitos de clientes.
  | 'CUSTOMER_DEPOSITS_LIABILITY'
  // 173: intereses de ahorro (gasto e intereses por pagar).
  | 'CUSTOMER_SAVINGS_INTEREST_EXPENSE' | 'CUSTOMER_SAVINGS_INTEREST_PAYABLE' | 'CUSTOMER_ACCOUNT_FEE_INCOME';

export const ACCOUNTING_ACCOUNT_ROLES: readonly AccountingAccountRole[] = [
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE',
  'INTEREST_INCOME', 'LATE_FEE_INCOME', 'OTHER_CHARGE_INCOME', 'LOAN_FEE_INCOME',
  'LOAN_FEE_DEFERRED_INCOME', 'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE',
  'LOAN_FEE_COST_RECOVERY', 'CREDIT_LOSS_EXPENSE', 'CREDIT_LOSS_ALLOWANCE',
  'CHARGE_OFF_LOSS_EXPENSE', 'CHARGED_OFF_RECOVERY_INCOME',
  'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL',
  'WORKOUT_CAPITALIZATION',
  'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE',
  'PAYROLL_NET_PAYABLE',
  'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE',
  'CUSTOMER_DEPOSITS_LIABILITY',
  'CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', 'CUSTOMER_ACCOUNT_FEE_INCOME'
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
  /** 139: número, tipo, módulo, correlación y quién asentó. */
  entryNumber?: string;
  entryType?: string;
  sourceModule?: string;
  correlationId?: string;
  postedByUserId?: string;
  postedAt?: string;
}

export interface AccountingEntryLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  direction: 'DEBIT' | 'CREDIT';
  amount: string;
  debit?: string;
  credit?: string;
  description?: string | null;
  loanId?: string | null;
  loanNumber?: string | null;
  clientName?: string | null;
  branchName?: string | null;
}

export interface AccountingEntryDetail extends AccountingEntry {
  lines: AccountingEntryLine[];
  totalDebit?: string;
  totalCredit?: string;
  balanced?: boolean;
  components?: Array<{ component: string; amount: string; loanId: string | null; roleCode: string; direction: string }>;
  reversalOf?: { id: string; entryNumber: string } | null;
  reversedBy?: { id: string; entryNumber: string } | null;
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

// --- Diario general (139) -------------------------------------------------------

export type JournalEntryType = 'OPERATIONAL' | 'MANUAL' | 'OPENING_BALANCE' | 'REVERSAL' | 'CHECKPOINT' | 'CLOSING';

export interface JournalBookLine {
  lineId: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  description: string | null;
  loanId: string | null;
  loanNumber: string | null;
}

export interface JournalBookEntry {
  id: string;
  entryNumber: string;
  accountingDate: string;
  entryType: JournalEntryType;
  sourceModule: string;
  operationType: string;
  sourceType: string;
  sourceId: string;
  description: string;
  currency: string;
  amount: string;
  status: 'POSTED' | 'REVERSED';
  reversalOfEntryId: string | null;
  reversedByEntryId: string | null;
  branchName: string;
  createdBy: string;
  postedBy: string | null;
  lines: JournalBookLine[];
}

export interface JournalBook {
  currency: string;
  from: string;
  to: string;
  page: number;
  limit: number;
  totalEntries: number;
  totalPages: number;
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
  entries: JournalBookEntry[];
}

export interface GeneralLedgerLine {
  lineId: string;
  entryId: string;
  entryNumber: string;
  businessDate: string;
  operationType: string;
  sourceType: string;
  description: string;
  lineDescription: string | null;
  entryStatus: string;
  loanNumber: string | null;
  debit: string;
  credit: string;
  runningBalance: string;
  currency: string;
}

export interface GeneralLedger {
  currency: string;
  account: AccountingAccount;
  openingBalance: string;
  lines: GeneralLedgerLine[];
}

export type ManualEntryStatus = 'DRAFT' | 'POSTED' | 'CANCELED';

export interface ManualEntryLine {
  id: string;
  lineNumber: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  description: string | null;
  branchId: string | null;
  loanId: string | null;
  loanNumber: string | null;
}

export interface ManualEntry {
  id: string;
  entryType: 'MANUAL' | 'OPENING_BALANCE';
  status: ManualEntryStatus;
  branchId: string;
  branchName: string;
  accountingDate: string;
  description: string;
  currency: string;
  version: number;
  createdByUserId: string;
  createdBy: string;
  postedBy: string | null;
  postedAt: string | null;
  journalEntryId: string | null;
  entryNumber: string | null;
  journalStatus: string | null;
  reversedByEntryId: string | null;
  cancelReason: string | null;
  totalDebit: string;
  totalCredit: string;
  lineCount: number;
  lines?: ManualEntryLine[];
  balanced?: boolean;
  difference?: string;
}

// --- Cartera devengada (140) ------------------------------------------------------

export type FeeTreatment = 'IMMEDIATE_INCOME' | 'EFFECTIVE_INTEREST' | 'RECEIVABLE' | 'PASS_THROUGH' | 'TAX';
export type ProductChargeCategory = 'ORIGINATION_FEE' | 'SERVICE_FEE' | 'LEGAL_FEE' | 'INSURANCE' | 'TAX' | 'OTHER';
export const PRODUCT_CHARGE_CATEGORIES: readonly ProductChargeCategory[] = [
  'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
];
export const FEE_TREATMENTS: readonly FeeTreatment[] = [
  'IMMEDIATE_INCOME', 'EFFECTIVE_INTEREST', 'RECEIVABLE', 'PASS_THROUGH', 'TAX'
];

export interface LoanAccountingPolicy {
  version: number | null;
  recognitionBasis: 'ACCRUAL' | 'CASH';
  interestAccrualMethod: 'DAILY' | 'DUE_DATE';
  accrualSuspensionDays: number | null;
  feeTreatments: Record<ProductChargeCategory, FeeTreatment>;
}

export interface CreditLossPolicy {
  id: string;
  version: number;
  exposureBase: 'PRINCIPAL' | 'PRINCIPAL_AND_ACCRUED';
  buckets: Array<{ minDaysPastDue: number; ratePercent: string }>;
  changeReason: string;
  createdAt: string;
}

export interface LoanPolicyView {
  policy: LoanAccountingPolicy;
  history: Array<{ version: number; status: string; recognitionBasis: string; interestAccrualMethod: string;
    accrualSuspensionDays: number | null; changeReason: string; createdBy: string; createdAt: string }>;
  creditLoss: CreditLossPolicy | null;
}

export interface LoanAccountingRun {
  id: string;
  status: string;
  payload: { kind: 'ACCRUAL' | 'PROVISION'; operationalDate: string };
  result: { loans?: number; adjusted?: number; adjustments?: number; failed?: number } | null;
  lastError: string | null;
  createdAt: string;
  finishedAt: string | null;
  requestedBy: string | null;
}

export interface LoanChargeOff {
  id: string;
  loanId: string;
  loanNumber: string;
  currency: string;
  status: 'REQUESTED' | 'APPLIED' | 'REJECTED';
  requestReason: string;
  requestedByUserId: string;
  requestedBy: string;
  requestedAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  principalAmount: string | null;
  interestAmount: string | null;
  lateFeeAmount: string | null;
  feeAmount: string | null;
  allowanceUsed: string | null;
  lossAmount: string | null;
  entryNumber: string | null;
  journalEntryId: string | null;
}

export type PortfolioComponent = 'PRINCIPAL' | 'INTEREST' | 'LATE_FEE' | 'FEES';

export interface PortfolioReconciliationComponent {
  component: PortfolioComponent;
  roleCode: string;
  roleConfigured: boolean;
  expected: string;
  recognized: string | null;
  ledger: string;
  ledgerWithoutLoan: string;
  difference: string;
  pendingAccrual: string;
  unposted: string;
  unexplained: string;
  loansWithDifference: number;
  matches: boolean;
}

export interface PortfolioReconciliation {
  currency: string;
  asOf: string;
  loans: number;
  components: PortfolioReconciliationComponent[];
  chargedOff: { loans: number; principal: string };
  matches: boolean;
}

export interface PortfolioReconciliationLoanRow {
  loanId: string;
  loanNumber: string;
  status: string;
  chargedOff: boolean;
  suspended: boolean;
  component: PortfolioComponent;
  expected: string;
  recognized: string | null;
  ledger: string;
  difference: string;
  pendingAccrual: string;
  unposted: string;
  unexplained: string;
}

export interface PortfolioLoanDetail {
  loanId: string;
  loanNumber: string;
  status: string;
  chargedOff: boolean;
  currency: string;
  asOf: string;
  components: Array<Omit<PortfolioReconciliationLoanRow, 'loanId' | 'loanNumber' | 'status' | 'chargedOff' | 'suspended'> & {
    lines: Array<{ lineId: string; entryId: string; entryNumber: string; accountingDate: string; operationType: string;
      entryType: string; entryStatus: string; description: string; accountCode: string; accountName: string;
      debit: string; credit: string }>;
  }>;
  deferred: { recognized: string; amortized: string; capitalizationRecognized: string; capitalizationRealized: string; allowance: string };
  installments: Array<{ installmentNumber: number; dueDate: string; interest: string; interestPaid: string; charges: string;
    chargesPaid: string; total: string; paid: string }>;
  adjustments: Array<{ id: string; kind: string; operationalDate: string; amount: string; trigger: string;
    eventStatus: string | null; entryNumber: string | null; journalEntryId: string | null }>;
  unpostedEvents: Array<{ id: string; operationType: string; status: string; businessDate: string; amount: string }>;
  chargeOffs: LoanChargeOff[];
}

/**
 * Solicitud de reverso de un asiento manual (148): la pide una persona y la
 * decide otra. `canDecide` lo calcula el backend para quien consulta.
 */
export interface ManualReversalRequest {
  id: string;
  manualEntryId: string;
  branchId: string;
  branchName: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string;
  accountingDate: string | null;
  requestedByUserId: string;
  requestedBy: string;
  requestedAt: string;
  decidedByUserId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  reversalEntryId: string | null;
  entryDescription: string;
  entryDate: string;
  currency: string;
  entryNumber: string | null;
  canDecide: boolean;
}
