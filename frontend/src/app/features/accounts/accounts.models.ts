/**
 * Cuentas de Clientes (schemas 160–164): contrato del backend.
 *
 * Los saldos los deriva el servidor del subledger. Desde 164 las operaciones
 * monetarias son el depósito y el retiro en efectivo integrados con Caja y
 * Contabilidad (`monetaryOperations: 'CASH_DEPOSITS_AND_WITHDRAWALS'`). La
 * pantalla no calcula ni edita saldos; los importes viajan como texto exacto.
 */
export type AccountProductType = 'SAVINGS_DEMAND' | 'CUSTOMER_BALANCE' | 'CURRENT_ACCOUNT' | 'TERM_DEPOSIT' | 'INTERNAL_ACCOUNT';
export type AccountStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED' | 'CLOSED';
export type AccountRestriction = 'NONE' | 'NO_DEBITS' | 'NO_CREDITS' | 'TOTAL';
export type DueDiligenceLevel = 'SIMPLIFIED' | 'STANDARD' | 'ENHANCED';
export type MonetaryOperations = 'NOT_IMPLEMENTED' | 'CASH_DEPOSITS_ONLY' | 'CASH_DEPOSITS_AND_WITHDRAWALS';

export interface AccountsAvailability {
  commercial: { available: boolean; reason: 'PROVIDER_CONTRACT_PENDING' | 'ENTITLEMENT_UNAVAILABLE' | null };
  classes: Array<{
    code: string; label: string; requiresAuthorization: boolean; authorized: boolean;
    lastAction: string | null; authority: string | null; licenseReference: string | null;
    validFrom: string | null; validUntil: string | null; recordedAt: string | null;
    signatureVerified?: boolean | null; legacyUnsignedRecords?: number; legalValidUntil?: string | null;
    keyId?: string | null; importedVia?: string | null;
  }>;
  types: Array<{
    code: AccountProductType; label: string; regulatoryClass: string; family: string;
    numberingModule: string; isAvailable: boolean; authorized: boolean; canConfigure: boolean;
  }>;
  monetaryOperations: MonetaryOperations;
}

export interface AccountTerminology { labels: Record<string, string>; defaults: Record<string, string>; changed?: string[] }

export interface AccountProduct {
  id: string; code: string; productType: AccountProductType; productTypeLabel: string; status: 'ACTIVE' | 'INACTIVE';
  currentVersion: number; regulatoryClass: string; family: string; name: string; description: string | null;
  currency: string; requiresAffiliation: boolean; affiliationType: string | null;
  minDueDiligenceLevel: DueDiligenceLevel | null; requiresIdentityDocument: boolean;
  requiresOpeningApproval: boolean; maxAccountsPerClient: number | null;
  minOpeningAmount: string | null; minBalance: string | null; maxWithdrawalPerOperation: string | null;
  maxWithdrawalPerDay: string | null; dualControlThreshold: string | null; dormancyDays: number | null;
  versions?: Array<{ version: number; name: string; changeReason: string; createdAt: string }>;
}

export interface AccountProductVersionInput {
  name: string; description?: string | null; requiresAffiliation: boolean; affiliationType: 'MEMBER' | null;
  minDueDiligenceLevel: DueDiligenceLevel | null; requiresIdentityDocument: boolean;
  requiresOpeningApproval: boolean; maxAccountsPerClient: number | null; changeReason: string;
}

export interface AccountCapabilities {
  canApprove: boolean; canReject: boolean; canSuspend: boolean; canReactivate: boolean;
  canRestrict: boolean; canClose: boolean; selfApprovalBlocked: boolean;
  /** 161: el usuario tiene relación con una parte de la cuenta. */
  conflictBlocked?: boolean;
  /** 161: falta una declaración de conflictos vigente. */
  declarationRequired?: boolean;
  /** 162: puede colocar una retención administrativa. */
  canPlaceHold?: boolean;
  /** 163: puede recibir un depósito en efectivo (Caja y la base vuelven a validar). */
  canDeposit?: boolean;
  /** 164: puede solicitar o entregar un retiro en efectivo. */
  canWithdraw?: boolean;
  /** 168: puede emitir un estado de cuenta formal. */
  canIssueStatement?: boolean;
}

export interface CustomerAccount {
  id: string; accountNumber: string | null; status: AccountStatus; restriction: AccountRestriction; currency: string;
  productId: string; productType: AccountProductType; productCode: string; productName: string; productVersion: number;
  requiresOpeningApproval: boolean; family: string; branchName: string; requestedBy: string; requestedAt: string;
  requestReason: string | null; decidedAt: string | null; decisionReason: string | null; activatedAt: string | null;
  closedAt: string | null; closeReason: string | null; version: number;
  holderClientId: string | null; holderFirstName: string | null; holderLastName: string | null;
  /** 162: saldos derivados del subledger, texto decimal exacto (nunca Number). */
  ledgerBalance: string; heldBalance: string; minimumBalance: string; availableBalance: string;
  balanceSource: 'SUBLEDGER'; monetaryOperations: MonetaryOperations;
  capabilities?: AccountCapabilities;
}

export interface CustomerAccountDetail extends CustomerAccount {
  parties: Array<{ id: string; clientId: string; role: string; validFrom: string; validUntil: string | null; firstName: string; lastName: string }>;
  events: Array<{ id: string; eventType: string; previousStatus: string | null; newStatus: string;
    previousRestriction: string | null; newRestriction: string; reason: string | null; createdAt: string; actorName: string | null }>;
}

export interface AccountList { items: CustomerAccount[]; total: number; page: number; pageSize: number; monetaryOperations: MonetaryOperations }

export interface PartyAffiliation {
  id: string; clientId: string; affiliationType: string; memberReference: string | null; status: 'ACTIVE' | 'ENDED';
  startedOn: string; endedOn: string | null; endedReason: string | null;
}

export interface ComplianceProfileVersion {
  id: string; version: number; nationality: string; residenceCountry: string; pepStatus: string;
  economicActivity: string; sourceOfFunds: string; sourceOfFundsDetail: string | null; expectedMonthlyBand: string;
  riskRating: string; dueDiligenceLevel: DueDiligenceLevel; nextReviewOn: string; preparedByName: string | null;
  preparedAt: string; decision: 'APPROVED' | 'RETURNED' | null; reviewReason: string | null; reviewedByName: string | null;
  reviewedAt: string | null;
}

export interface ComplianceProfile {
  clientId: string; state: 'MISSING' | 'PENDING_REVIEW' | 'RETURNED' | 'EXPIRED' | 'CURRENT';
  current: ComplianceProfileVersion | null; history: ComplianceProfileVersion[]; canReviewLatest: boolean;
}

export interface ComplianceProfileInput {
  nationality: string; residenceCountry: string; pepStatus: string; economicActivity: string; sourceOfFunds: string;
  sourceOfFundsDetail: string | null; expectedMonthlyBand: string; riskRating: string;
  dueDiligenceLevel: DueDiligenceLevel; notes: string | null; nextReviewOn: string;
}

/** Datos mínimos de un cliente para elegir titular (no es el modelo del expediente). */
export interface ApprovedClientOption { id: string; firstName: string; lastName: string; documentNumber?: string }

/** 161: cuenta propia, solo lectura. */
export interface MyAccount {
  id: string; accountNumber: string | null; status: AccountStatus; restriction: AccountRestriction; currency: string;
  activatedAt: string | null; requestedAt: string; productName: string; family: string; branchName: string;
  ledgerBalance: string; heldBalance: string; availableBalance: string; balanceSource: 'SUBLEDGER';
  monetaryOperations: MonetaryOperations;
}

export type Relationship = 'SELF' | 'SPOUSE_PARTNER' | 'PARENT' | 'CHILD' | 'SIBLING' | 'OTHER_FAMILY' | 'BUSINESS_PARTNER' | 'OTHER';
export interface DeclarationRelation {
  relationship: Relationship; clientId: string | null; description: string | null;
  clientFirstName?: string | null; clientLastName?: string | null;
}
export interface ConflictDeclaration {
  id: string; version: number; statement: 'NO_RELEVANT_RELATIONSHIPS' | 'HAS_RELATIONSHIPS'; validUntil: string;
  notes: string | null; declaredAt: string; reviewDecision: 'ACCEPTED' | 'RETURNED' | null; reviewReason: string | null;
  reviewedByName: string | null; reviewedAt: string | null; relations?: DeclarationRelation[];
}
export interface MyDeclaration {
  current: ConflictDeclaration | null; history: ConflictDeclaration[]; isCurrent: boolean; required: boolean; maxMonths: number;
}
export interface DeclarationInput {
  statement: 'NO_RELEVANT_RELATIONSHIPS' | 'HAS_RELATIONSHIPS';
  relations: Array<{ relationship: Relationship; clientId: string | null; description: string | null }>;
  validUntil?: string; notes?: string | null;
}
export interface IdentityLink {
  id: string; userId: string; userName: string; clientId: string; clientFirstName: string; clientLastName: string;
  documentType: string | null; documentNumber: string | null; basis: 'DOCUMENT_MATCH' | 'DECLARED' | 'ADMIN';
  status: 'PENDING' | 'CONFIRMED' | 'DISMISSED' | 'ENDED'; detectedAt: string; resolutionReason: string | null;
  resolvedByName: string | null; resolvedAt: string | null; version: number; accountsAsParty: number; canResolve: boolean;
}
export interface DeclarationReviewItem extends ConflictDeclaration {
  userId: string; userName: string; isCurrent: boolean; canReview: boolean;
}

/** 162: saldos de una cuenta; a una fecha pasada solo el contable es reconstruible. */
export interface AccountBalance {
  accountId: string; currency: string; asOf: string | null; ledgerBalance: string;
  heldBalance: string | null; minimumBalance: string | null; availableBalance: string | null;
  balanceSource: 'SUBLEDGER'; monetaryOperations: MonetaryOperations;
}
export type MovementDirection = 'CREDIT' | 'DEBIT';
export interface AccountMovement {
  id: string; sequence: string; movementType: string; movementLabel: string; direction: MovementDirection; amount: string;
  currency: string; operationalDate: string; recordedAt: string; createdByName?: string | null; sourceModule: string;
  sourceType: string; documentReferences: Array<{ kind: string; reference: string }>; description: string | null;
  reversalOf: string | null; reversedBy: string | null; balanceAfter: string;
}
export interface MovementFilters { from?: string; to?: string; direction?: MovementDirection | ''; page?: number; pageSize?: number }
export interface MovementPage {
  items: AccountMovement[]; total: number; page: number; pageSize: number;
  period: { from: string | null; to: string | null; openingBalance: string | null; credits: string; debits: string };
  balanceSource: 'SUBLEDGER'; monetaryOperations: MonetaryOperations;
}
export type HoldStatus = 'ACTIVE' | 'RELEASED' | 'CONSUMED' | 'EXPIRED';
export interface AccountHold {
  id: string; kind: 'ADMINISTRATIVE' | 'OPERATIONAL'; amount: string; currency: string; reason: string; status: HoldStatus;
  expiresAt: string | null; effective: boolean; createdByName: string | null; createdAt: string; closedByName: string | null;
  closedAt: string | null; closeReason: string | null; version: number; canRelease?: boolean;
}

// --- Depósitos en efectivo (163) ------------------------------------------------
export interface DenominationLine { denominationId: string; quantity: number }
export interface DepositDenomination { id: string; faceValue: string; kind: string }
export interface DepositSession {
  id: string; sessionCode: string | null; operationalDate: string; branchId: string; branchName: string;
  registerCode: string; registerName: string;
}
export interface DepositContext {
  accountId: string; accountNumber: string; currency: string; status: string; restriction: string;
  depositor: { clientId: string; firstName: string | null; lastName: string | null; relationship: 'PRIMARY_HOLDER' } | null;
  sessions: DepositSession[]; denominations: DepositDenomination[];
  accountingConfigured: boolean; commercialAvailable: boolean;
}
export interface DepositInput {
  depositorClientId: string; amount: string; cashSessionId: string | null;
  receivedLines: DenominationLine[]; changeLines: DenominationLine[]; description: string | null; idempotencyKey: string;
}
export interface AccountDeposit {
  id: string; accountId: string; accountNumber: string; depositorClientId: string; depositorFirstName: string;
  depositorLastName: string; branchName: string; currency: string; amount: string; receivedAmount: string;
  changeAmount: string; operationalDate: string; cashOperationCode: string; journalEntryNumber: string;
  voucherNumber: string | null; custodianName: string | null; createdByName: string | null; createdAt: string;
  description: string | null; replayed?: boolean;
}
export interface DepositPage { items: AccountDeposit[]; total: number; page: number; pageSize: number }
export interface VoucherLine { faceValue: string; kind: string; quantity: number }
export interface AccountVoucher {
  id: string; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_DEPOSIT'; voucherNumber: string; cashOperationCode: string; journalEntryNumber: string;
    company: { name: string | null; taxIdType: string | null; taxId: string | null };
    branch: { name: string | null }; register: { code: string | null; name: string | null };
    cashier: { name: string | null; code: string | null };
    account: { number: string; productName: string; currency: string };
    depositor: { name: string; documentType: string | null; documentMasked: string | null; relationship: string };
    amount: string; receivedAmount: string; changeAmount: string; received: VoucherLine[]; change: VoucherLine[];
    ledgerBalanceAfter: string; operationalDate: string; recordedAt: string; recordedBy: string | null; description: string | null;
  };
}

// --- Retiros en efectivo (164) ---------------------------------------------------
export type WithdrawalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'EXPIRED' | 'CANCELLED' | 'EXECUTED';
export interface WithdrawalInventoryLine { denominationId: string; faceValue: string; kind: string; available: number }
export interface WithdrawalSession extends DepositSession { inventory: WithdrawalInventoryLine[] }
export interface WithdrawalContext {
  accountId: string; accountNumber: string; currency: string; status: string; restriction: string;
  holder: { clientId: string; firstName: string | null; lastName: string | null; relationship: 'PRIMARY_HOLDER' } | null;
  balance: { ledgerBalance: string; heldBalance: string | null; minimumBalance: string | null; availableBalance: string | null };
  policy: { approvalThreshold: string | null; maxPerOperation: string | null; maxPerDay: string | null;
    withdrawnToday: string; committedPending: string; remainingToday: string | null };
  sessions: WithdrawalSession[];
  accountingConfigured: boolean; commercialAvailable: boolean; authorized: boolean; canExecute: boolean;
}
export interface WithdrawalInput {
  holderClientId: string; amount: string; cashSessionId: string | null; deliveredLines: DenominationLine[];
  description: string | null; idempotencyKey: string;
}
export interface WithdrawalExecuteInput {
  version: number; cashSessionId: string | null; deliveredLines: DenominationLine[]; idempotencyKey: string;
}
export interface WithdrawalCapabilities {
  canApprove: boolean; canReject: boolean; canCancel: boolean; canExecute: boolean;
  selfApprovalBlocked: boolean; approverExecutionBlocked: boolean;
}
export interface AccountWithdrawal {
  id: string; accountId: string; accountNumber: string; holderClientId: string; holderFirstName: string; holderLastName: string;
  status: WithdrawalStatus; effectiveStatus: WithdrawalStatus; requiresApproval: boolean; approvalThreshold: string | null;
  currency: string; amount: string; holdId: string | null; expiresAt: string | null; description: string | null;
  requestedBy: string; requestedByName: string | null; requestedAt: string;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string | null; decisionReason: string | null;
  closedByName: string | null; closedAt: string | null; closeReason: string | null;
  executedByName: string | null; executedAt: string | null; operationalDate: string | null;
  cashOperationCode: string | null; journalEntryNumber: string | null; voucherNumber: string | null;
  version: number; capabilities: WithdrawalCapabilities; replayed?: boolean;
}
export interface WithdrawalPage { items: AccountWithdrawal[]; total: number; page: number; pageSize: number }
export interface WithdrawalVoucher {
  id: string; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_WITHDRAWAL'; voucherNumber: string; cashOperationCode: string; journalEntryNumber: string;
    accountMovementId: string; withdrawalId: string;
    company: { name: string | null; taxIdType: string | null; taxId: string | null };
    branch: { name: string | null }; register: { code: string | null; name: string | null };
    cashier: { name: string | null; code: string | null };
    account: { number: string; productName: string; currency: string };
    holder: { name: string; documentType: string | null; documentMasked: string | null; relationship: string };
    amount: string; delivered: VoucherLine[];
    approval: { required: false } | { required: true; reference: string; requestedBy: string | null; requestedAt: string | null;
      approvedBy: string | null; approvedAt: string | null };
    ledgerBalanceAfter: string; operationalDate: string; recordedAt: string; description: string | null;
  };
}


export type AccountOperationKind = 'DEPOSIT_APPROVAL' | 'DEPOSIT_REVERSAL' | 'WITHDRAWAL_REVERSAL';
export interface AccountOperation {
 id:string;account_id:string;accountNumber:string;client_id:string;kind:AccountOperationKind;
 amount:string;currency:string;status:string;version:number;reason:string;evidence:string;
 requested_by:string;decided_by:string|null;expires_at:string;requested_at:string;expired?:boolean;
 original_deposit_id:string|null;original_withdrawal_id:string|null;deposit_id:string|null;
 cash_sequence_code:string|null;
 events?:Array<{status:string;reason:string;recorded_at:string}>;
 voucher?:{voucher_number:string;snapshot:Record<string,unknown>;snapshot_sha256:string}|null;
}

// --- Estados de cuenta (168) -------------------------------------------------------
export type StatementMovementKind = 'DEPOSIT' | 'WITHDRAWAL' | 'DEPOSIT_REVERSAL' | 'WITHDRAWAL_REVERSAL' | 'COMPENSATION' | 'OTHER';
export type StatementNature = 'ORIGINAL' | 'COMPENSATION' | 'REVERSED';
export interface StatementLink { movementId: string; voucher: string | null; operationalDate: string }
export interface StatementItem {
  id: string; sequence: string; operationalDate: string; recordedAt: string | null; movementType: string;
  kind: StatementMovementKind; concept: string; direction: MovementDirection; voucher: string | null; cashOperation: string | null;
  credit: string | null; debit: string | null; balanceAfter: string; original: StatementLink | null; reversedBy: StatementLink | null;
  /** Solo personal autorizado: nota libre del operador. */
  note?: string | null;
}
export interface StatementSummary {
  openingBalance: string; totalCredits: string; totalDebits: string; closingBalance: string;
  movementCount: number; creditCount: number; debitCount: number;
}
export interface StatementView {
  accountId: string; accountNumber: string | null; currency: string; status: AccountStatus; today: string;
  period: { from: string; to: string }; summary: StatementSummary;
  filtered: { total: number; credits: string; debits: string } | null;
  items: StatementItem[]; total: number; page: number; pageSize: number;
  issuable: boolean; maxMovements: number; balanceBasis: 'LEDGER_BY_OPERATIONAL_DATE'; availableBalanceHistorical: false;
}
export interface StatementFilters {
  from?: string; to?: string; direction?: MovementDirection | ''; nature?: StatementNature | ''; type?: string;
  page?: number; pageSize?: number;
}
export interface IssuedStatement {
  id: string; statementNumber: string; accountId: string; periodFrom: string; periodTo: string; currency: string;
  openingBalance: string; totalCredits: string; totalDebits: string; closingBalance: string; movementCount: number;
  templateVersion: string; snapshotSha256: string; documentSha256: string; documentPages: number; documentBytes: number;
  issuedVia: 'STAFF' | 'SELF_SERVICE'; issuedAt: string; issuedByName?: string | null; replayed?: boolean;
}
export interface IssuedStatementPage { items: IssuedStatement[]; total: number; page: number; pageSize: number }
