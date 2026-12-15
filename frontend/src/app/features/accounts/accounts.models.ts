/**
 * Cuentas de Clientes (schemas 160–170): contrato del backend.
 *
 * Los saldos los deriva el servidor del subledger. Las operaciones monetarias
 * son el depósito y el retiro en efectivo integrados con Caja y Contabilidad,
 * las transferencias internas sin Caja (169) y el pago de préstamos del titular
 * con fondos de la cuenta (170, el cobro canónico de Préstamos)
 * (`monetaryOperations: 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS'`).
 * La pantalla no calcula ni edita saldos; los importes viajan como texto exacto.
 */
export type AccountProductType = 'SAVINGS_DEMAND' | 'CUSTOMER_BALANCE' | 'CURRENT_ACCOUNT' | 'TERM_DEPOSIT' | 'INTERNAL_ACCOUNT';
export type AccountStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED' | 'CLOSED';
export type AccountRestriction = 'NONE' | 'NO_DEBITS' | 'NO_CREDITS' | 'TOTAL';
export type DueDiligenceLevel = 'SIMPLIFIED' | 'STANDARD' | 'ENHANCED';
export type MonetaryOperations = 'NOT_IMPLEMENTED' | 'CASH_DEPOSITS_ONLY' | 'CASH_DEPOSITS_AND_WITHDRAWALS'
  | 'CASH_DEPOSITS_WITHDRAWALS_AND_TRANSFERS' | 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS';

export interface AccountsAvailability {
  capacity?: { used: number; limit: number | null; remaining: number | null; canRequest: boolean };
  commercial: { available: boolean; reason: 'PROVIDER_CONTRACT_PENDING' | 'ENTITLEMENT_UNAVAILABLE' | 'SUBSCRIPTION_INACTIVE' | 'ENTERPRISE_REQUIRED' | null };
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
  /** 169: política de transferencias internas de la versión vigente. */
  transfersEnabled?: boolean; maxTransferPerOperation?: string | null; maxTransferPerDay?: string | null;
  transferApprovalThreshold?: string | null;
  /** 170: pagos de préstamos del titular con fondos de la cuenta. */
  loanPaymentsEnabled?: boolean; loanPaymentApprovalThreshold?: string | null;
  /** 171: la cuenta puede respaldar débitos automáticos de cuotas (exige pagos de préstamos). */
  loanAutodebitEnabled?: boolean;
  versions?: Array<{ version: number; name: string; changeReason: string; createdAt: string; createdByName?: string | null }>;
}

export interface AccountProductVersionInput {
  name: string; description?: string | null; requiresAffiliation: boolean; affiliationType: 'MEMBER' | null;
  minDueDiligenceLevel: DueDiligenceLevel | null; requiresIdentityDocument: boolean;
  requiresOpeningApproval: boolean; maxAccountsPerClient: number | null; changeReason: string;
  /** Saldos y retiros: texto decimal exacto; null, sin límite. */
  minOpeningAmount?: string | null; minBalance?: string | null; maxWithdrawalPerOperation?: string | null;
  maxWithdrawalPerDay?: string | null; dualControlThreshold?: string | null;
  /** Días sin actividad del titular para marcar la cuenta inactiva; null, sin seguimiento. */
  dormancyDays?: number | null;
  /** 169: los límites solo valen con transferencias habilitadas; el backend lo valida. */
  transfersEnabled?: boolean; maxTransferPerOperation?: string | null; maxTransferPerDay?: string | null;
  transferApprovalThreshold?: string | null;
  /** 170: el umbral solo vale con pagos de préstamos habilitados; el backend lo valida. */
  loanPaymentsEnabled?: boolean; loanPaymentApprovalThreshold?: string | null;
  /** 171: débitos automáticos de cuotas; exige pagos de préstamos habilitados. */
  loanAutodebitEnabled?: boolean;
}

export interface AccountCapabilities {
  canApprove: boolean; canReject: boolean; canSuspend: boolean; canReactivate: boolean;
  canRestrict: boolean; canClose: boolean; selfApprovalBlocked: boolean;
  /** 187: cierre en un paso entregando el saldo en caja o a otra cuenta del titular. */
  canCloseWithBalance?: boolean;
  /** 161: el usuario tiene relación con una parte de la cuenta. */
  conflictBlocked?: boolean;
  /** 161: falta una declaración de conflictos vigente. */
  declarationRequired?: boolean;
  /** 162: puede colocar una retención administrativa. */
  canPlaceHold?: boolean;
  canReleaseHolds?: boolean;
  /** 163: puede recibir un depósito en efectivo (Caja y la base vuelven a validar). */
  canDeposit?: boolean;
  /** 164: puede solicitar o entregar un retiro en efectivo. */
  canWithdraw?: boolean;
  /** 168: puede emitir un estado de cuenta formal. */
  canIssueStatement?: boolean;
  /** 169: puede iniciar una transferencia interna desde esta cuenta. */
  canTransfer?: boolean;
}

export interface CustomerAccount {
  licenseMode?: 'FULL' | 'EXIT' | 'READ_ONLY';
  id: string; accountNumber: string | null; status: AccountStatus; restriction: AccountRestriction; currency: string;
  productId: string; productType: AccountProductType; productCode: string; productName: string; productVersion: number;
  requiresOpeningApproval: boolean; family: string; branchName: string; requestedByName?: string | null; requestedBy: string; requestedAt: string;
  requestReason: string | null; decidedAt: string | null; decisionReason: string | null; activatedAt: string | null;
  closedAt: string | null; closeReason: string | null; version: number;
  holderClientId: string | null; holderFirstName: string | null; holderLastName: string | null;
  /** K5-B: una empresa titular opera con la instrucción de sus firmantes. */
  holderPartyType?: 'PERSON' | 'COMPANY' | null;
  /** 162: saldos derivados del subledger, texto decimal exacto (nunca Number). */
  ledgerBalance: string; heldBalance: string; minimumBalance: string; availableBalance: string;
  balanceSource: 'SUBLEDGER'; monetaryOperations: MonetaryOperations;
  /** Inactividad (2026-11-09): calculada en el servidor con la actividad del titular; solo marca y avisa. */
  dormancyDays?: number | null; lastCustomerActivityOn?: string | null; dormantOn?: string | null;
  activityState?: AccountActivityState;
  capabilities?: AccountCapabilities;
}
export type AccountActivityState = 'NOT_APPLICABLE' | 'ACTIVE' | 'APPROACHING' | 'DORMANT';

export interface CustomerAccountDetail extends CustomerAccount {
  parties: Array<{ id: string; clientId: string; role: string; validFrom: string; validUntil: string | null; firstName: string; lastName: string }>;
  events: Array<{ id: string; eventType: string; previousStatus: string | null; newStatus: string;
    previousRestriction: string | null; newRestriction: string; reason: string | null; createdAt: string; actorName: string | null }>;
}

export interface AccountList { items: CustomerAccount[]; total: number; page: number; pageSize: number; monetaryOperations: MonetaryOperations }
/** Totales del listado filtrado por moneda; saldos como texto decimal exacto del subledger. */
export interface AccountsTotal { currency: string; accounts: number; activeAccounts: number; dormantAccounts?: number; ledgerBalance: string; heldBalance: string }
export interface AccountsSummary { totals: AccountsTotal[] }

/** Reporte de movimientos por período (2026-11-10): cada movimiento en su fecha; un reverso, en la suya. */
/** Filtros de cuenta: valen para el resumen, el detalle y el archivo. */
export interface AccountMovementsFilters { from: string; to: string; productId?: string; branchId?: string; account?: string; currency?: string }
export type AccountMovementState = 'ORIGINAL' | 'REVERSED' | 'CORRECTION';
/** Tipo y estado acotan solo el detalle y el archivo, nunca el resumen. */
export interface AccountMovementsDetailFilters extends AccountMovementsFilters {
  type?: string; state?: AccountMovementState; page?: number; pageSize?: number;
}
export interface AccountMovementsDetailItem {
  id: string; accountId: string; operationalDate: string; recordedAt: string; accountNumber: string | null; holderName: string | null;
  product: string; branch: string; movementType: string; kind: string; concept: string; direction: 'CREDIT' | 'DEBIT'; amount: string;
  currency: string; balanceAfter: string; state: AccountMovementState; closing: boolean; voucher: string | null;
  cashOperation: string | null; counterpart: string | null; loan: string | null; correctsVoucher: string | null;
  correctsDate: string | null; reversedByVoucher: string | null; reversedOn: string | null;
}
export interface AccountMovementsDetail {
  from: string; to: string; total: number; page: number; pageSize: number; holderNamesIncluded: boolean; items: AccountMovementsDetailItem[];
}
export interface AccountMovementsTotal { currency: string; movements: number; credits: string; debits: string; net: string;
  accounts: number; openingBalance: string; closingBalance: string }
export interface AccountMovementsGroup { currency: string; group: string; kind: string; concept: string; reversal: boolean;
  count: number; credits: string; debits: string; net: string }
export interface AccountMovementsSummary { from: string; to: string; totals: AccountMovementsTotal[]; groups: AccountMovementsGroup[] }

export interface PartyAffiliation {
  id: string; clientId: string; affiliationType: string; memberReference: string | null; status: 'ACTIVE' | 'ENDED';
  startedOn: string; endedOn: string | null; endedReason: string | null;
}

export interface ComplianceProfileVersion {
  occupation?: string | null; relationshipPurpose?: string | null; economicProfile?: string | null; expectedActivity?: string | null;
  id: string; version: number; nationality: string; residenceCountry: string; pepStatus: string;
  economicActivity: string; sourceOfFunds: string; sourceOfFundsDetail: string | null; expectedMonthlyBand: string;
  riskRating: string; dueDiligenceLevel: DueDiligenceLevel; nextReviewOn: string; preparedByName: string | null;
  preparedAt: string; decision: 'APPROVED' | 'RETURNED' | null; reviewReason: string | null; reviewedByName: string | null;
  reviewedAt: string | null; identityDocumentId?:string|null; notes?:string|null;
}

export interface ComplianceSelfReviewPolicy {
  policyVersion: number;
  status: 'NO_APPROVED_PROCEDURE';
  available: false;
  administration?: {
    status: 'BLOCKED';
    blockers: readonly ('NO_FORMAL_PROCEDURE' | 'NO_DESIGNATED_AUTHORITY')[];
  };
}

export interface ComplianceProfile {
  clientName?:string;
  defaults?: {economicActivity:string; occupation?: string | null};
  documents?: Array<{id:string;documentType:string;side:string;version:number;expiresOn:string|null}>;
  reviewers?: Array<{id:string;name:string;declarationCurrent:boolean}>;
  reviewBlockReason?: 'PERMISSION'|'PREPARER'|'CONFLICT_OR_BRANCH'|'DECLARATION'|null;
  selfReviewPolicy?: ComplianceSelfReviewPolicy;
  clientId: string; state: 'MISSING' | 'PENDING_REVIEW' | 'RETURNED' | 'EXPIRED' | 'CURRENT';
  current: ComplianceProfileVersion | null; history: ComplianceProfileVersion[]; canReviewLatest: boolean;
}

export interface ComplianceProfileInput {
  relationshipPurpose?: string | null; economicProfile?: string | null; expectedActivity?: string | null;
  nationality: string; residenceCountry: string; pepStatus: string; economicActivity: string; sourceOfFunds: string;
  sourceOfFundsDetail: string | null; expectedMonthlyBand: string; riskRating: string;
  dueDiligenceLevel: DueDiligenceLevel; notes: string | null; nextReviewOn: string; identityDocumentId?:string|null;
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
  accountingConfigured: boolean; commercialAvailable: boolean; exitAvailable?: boolean;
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
  accountingConfigured: boolean; commercialAvailable: boolean; exitAvailable?: boolean; authorized: boolean; canExecute: boolean;
}
export interface WithdrawalInput {
  holderClientId: string; amount: string; cashSessionId: string | null; deliveredLines: DenominationLine[];
  description: string | null; idempotencyKey: string; businessInstruction?: BusinessInstruction | null;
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
export type StatementMovementKind = 'DEPOSIT' | 'WITHDRAWAL' | 'DEPOSIT_REVERSAL' | 'WITHDRAWAL_REVERSAL'
  | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'TRANSFER_OUT_REVERSAL' | 'TRANSFER_IN_REVERSAL'
  | 'LOAN_PAYMENT' | 'LOAN_PRINCIPAL_PAYMENT' | 'LOAN_PAYMENT_REVERSAL' | 'COMPENSATION' | 'OTHER';
export type StatementNature = 'ORIGINAL' | 'COMPENSATION' | 'REVERSED';
export interface StatementLink { movementId: string; voucher: string | null; operationalDate: string }
export interface StatementItem {
  id: string; sequence: string; operationalDate: string; recordedAt: string | null; movementType: string;
  kind: StatementMovementKind; concept: string; direction: MovementDirection; voucher: string | null; cashOperation: string | null;
  /** 169: cuenta contraparte enmascarada de una transferencia. */
  counterpart?: string | null;
  /** 170: recibo REC y número del préstamo de un pago desde la cuenta. */
  loanReceipt?: string | null; loanNumber?: string | null;
  /** 173: período acreditado de un movimiento de intereses, `AAAA-MM-DD/AAAA-MM-DD`. */
  interestPeriod?: string | null;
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

// --- Transferencias internas (169) --------------------------------------------------
export type TransferStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'EXECUTED';
export type TransferReversalStatus = TransferStatus | 'REVIEW_REQUIRED';
export interface TransferCapabilities {
  canApprove: boolean; canReject: boolean; canCancel: boolean; canRequestReversal: boolean; selfApprovalBlocked: boolean;
}
export interface AccountTransfer {
  id: string; originAccountId: string; originAccountNumber: string; destinationAccountId: string; destinationAccountNumber: string;
  originClientId: string | null; originHolderFirstName: string | null; originHolderLastName: string | null;
  destinationClientId: string | null; destinationHolderFirstName: string | null; destinationHolderLastName: string | null;
  branchId: string; branchName: string; destinationBranchId?: string; destinationBranchName?: string;
  status: TransferStatus; effectiveStatus: TransferStatus; requiresApproval: boolean;
  approvalThreshold: string | null; currency: string; amount: string; concept: string; holdId: string | null; expiresAt: string | null;
  requestedBy: string; requestedByName: string | null; requestedAt: string;
  decidedBy: string | null; decidedByName: string | null; decidedAt: string | null; decisionReason: string | null;
  closedByName: string | null; closedAt: string | null; closeReason: string | null;
  executedByName: string | null; executedAt: string | null; operationalDate: string | null;
  journalEntryNumber: string | null; voucherNumber: string | null; reversalId: string | null;
  reversalStatus: TransferReversalStatus | null; reversalVoucherNumber: string | null;
  version: number; capabilities: TransferCapabilities; replayed?: boolean;
  /** Solo en el listado de una cuenta: enviada o recibida por esa cuenta. */
  direction?: 'OUTGOING' | 'INCOMING';
}
export interface TransferPage { items: AccountTransfer[]; total: number; page: number; pageSize: number }
export interface TransferContext {
  accountId: string; accountNumber: string; currency: string; status: AccountStatus; restriction: AccountRestriction;
  branchName: string; productName: string;
  holder: { clientId: string; firstName: string | null; lastName: string | null; relationship: 'PRIMARY_HOLDER' } | null;
  balance: { ledgerBalance: string; heldBalance: string | null; minimumBalance: string | null; availableBalance: string | null };
  policy: { transfersEnabled: boolean; approvalThreshold: string | null; maxPerOperation: string | null; maxPerDay: string | null;
    transferredToday: string; committedPending: string; remainingToday: string | null };
  accountingConfigured: boolean; commercialAvailable: boolean; exitAvailable?: boolean; authorized: boolean; canRequest: boolean; canExecute: boolean;
}
export interface TransferDestination {
  accountId: string; accountNumber: string; productName: string; currency: string; branchId: string; branchName: string;
  /** 193: false cuando la cuenta de destino es de otra sucursal de la empresa. */
  sameBranch: boolean; status: AccountStatus;
  holderName: string; sameHolder: boolean; eligible: boolean;
  reasons: Array<'SAME_ACCOUNT' | 'NOT_ACTIVE' | 'RESTRICTED' | 'CURRENCY' | 'BRANCH_HOLDER' | 'PRODUCT' | 'HOLDER'>;
}
export interface TransferInput {
  holderClientId: string; destinationAccountId: string; amount: string; concept: string; idempotencyKey: string;
  businessInstruction?: BusinessInstruction | null;
}
export interface TransferReversalCapabilities { canApprove: boolean; canReject: boolean; canCancel: boolean; selfApprovalBlocked: boolean }
export interface TransferReversal {
  id: string; transferId: string; originAccountId: string; originAccountNumber: string; destinationAccountId: string;
  destinationAccountNumber: string; status: TransferReversalStatus; effectiveStatus: TransferReversalStatus; currency: string;
  amount: string; reason: string; evidence: string; reviewReason: string | null; holdId: string | null; expiresAt: string;
  requestedBy: string; requestedByName: string | null; requestedAt: string; decidedByName: string | null; decidedAt: string | null;
  decisionReason: string | null; closeReason: string | null; executedAt: string | null; operationalDate: string | null;
  journalEntryNumber: string | null; voucherNumber: string | null; transferVoucherNumber: string | null; version: number;
  capabilities: TransferReversalCapabilities; replayed?: boolean;
}
export interface TransferReversalPage { items: TransferReversal[]; total: number; page: number; pageSize: number }
export interface TransferVoucher {
  id: string; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_TRANSFER' | 'ACCOUNT_TRANSFER_REVERSAL'; voucherNumber: string; transferId: string;
    reversalId: string | null; originalVoucherNumber: string | null; journalEntryNumber: string;
    company: { name: string | null; taxIdType: string | null; taxId: string | null }; branch: { name: string | null };
    operator: { name: string | null };
    origin: { accountNumber: string; productName: string; holderName: string; branchName?: string; ledgerBalanceAfter: string };
    destination: { accountNumber: string; productName: string; holderName: string; branchName?: string; ledgerBalanceAfter: string };
    amount: string; currency: string; concept: string; reason: string | null; status: 'EXECUTED';
    approval: { required: false } | { required: true; reference: string; requestedBy: string | null; requestedAt: string | null;
      approvedBy: string | null; approvedAt: string | null };
    operationalDate: string; recordedAt: string;
  };
}

// --- Pagos de préstamos desde cuentas (170) -------------------------------------
export type LoanPaymentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'EXECUTED' | 'REVERSED';
export type LoanPaymentAuthorizationMethod = 'SIGNED_FORM' | 'IN_PERSON_CONFIRMATION' | 'STANDING_MANDATE';
export type LoanPaymentAccountReason = 'STATUS' | 'RESTRICTED' | 'CURRENCY' | 'PRODUCT' | 'AUTHORIZATION' | 'ACCOUNTING' | 'NO_FUNDS';
export interface LoanPaymentAccountOption {
  accountId: string; accountNumber: string; productName: string; currency: string; branchName: string;
  status: AccountStatus; restriction: AccountRestriction; availableBalance: string; approvalThreshold: string | null;
  eligible: boolean; reasons: LoanPaymentAccountReason[];
}
export interface LoanPaymentContext {
  loanId: string; loanNumber: string; currency: string; clientId: string; holderIdentified: boolean;
  commercialAvailable: boolean; loanPayable: boolean; canRequest: boolean; accounts: LoanPaymentAccountOption[];
}
export interface LoanPaymentInput {
  loanId: string; amount: string; paymentType: 'INSTALLMENT' | 'PRINCIPAL'; principalStrategy: 'REDUCE_TERM' | 'REDUCE_PAYMENT' | null;
  notes: string | null; idempotencyKey: string;
  /** Cierre 2H: huella de la previsualización que se confirmó con el titular. */
  expectedIntent: string;
  authorization: { identityVerified: true; method: LoanPaymentAuthorizationMethod; reference: string; notes: string | null };
}
export interface AccountLoanPayment {
  id: string; accountId: string; accountNumber: string; loanId: string; loanNumber: string; clientId: string;
  holderFirstName: string | null; holderLastName: string | null; branchName: string; currency: string; amount: string;
  paymentType: 'INSTALLMENT' | 'PRINCIPAL'; principalStrategy: 'REDUCE_TERM' | 'REDUCE_PAYMENT' | null; notes: string | null;
  authorizationMethod: LoanPaymentAuthorizationMethod; authorizationReference: string; authorizationNotes: string | null;
  identityDocumentType: string | null; identityDocumentLast4: string | null;
  status: LoanPaymentStatus; effectiveStatus: LoanPaymentStatus; requiresApproval: boolean; approvalThreshold: string | null;
  holdId: string | null; expiresAt: string | null; requestedBy: string; requestedByName: string | null; requestedAt: string;
  decidedByName: string | null; decidedAt: string | null; decisionReason: string | null; closeReason: string | null;
  executedByName: string | null; executedAt: string | null; operationalDate: string | null; paymentId: string | null;
  receiptNumber: string | null; voucherNumber: string | null; reversedByName: string | null; reversedAt: string | null;
  reversalReason: string | null; reversalVoucherNumber: string | null; version: number; replayed?: boolean;
  capabilities: { canApprove: boolean; canReject: boolean; canCancel: boolean; selfApprovalBlocked: boolean };
}
export interface LoanPaymentPage { items: AccountLoanPayment[]; total: number; page: number; pageSize: number }
export interface LoanPaymentVoucher {
  id: string; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_LOAN_PAYMENT' | 'ACCOUNT_LOAN_PAYMENT_REVERSAL'; voucherNumber: string; loanPaymentId: string;
    originalVoucherNumber: string | null; journalEntryNumber: string | null;
    company: { name: string | null; taxIdType: string | null; taxId: string | null }; branch: { name: string | null };
    collectionBranch: { name: string | null }; operator: { name: string | null };
    account: { accountNumber: string; productName: string; holderName: string; ledgerBalanceAfter: string };
    loan: { number: string; receiptNumber: string; paymentType: 'INSTALLMENT' | 'PRINCIPAL'; principalStrategy: string | null };
    allocation: { capital: string; interest: string; lateFee: string; charges: string; other: string };
    authorization: { method: LoanPaymentAuthorizationMethod; reference: string; identityDocumentType: string | null;
      identityDocumentLast4: string | null };
    amount: string; currency: string; reason: string | null; status: 'EXECUTED' | 'REVERSED';
    /** 171: origen del cobro; un débito automático lleva el mandato que lo autorizó. */
    origin?: 'MANUAL' | 'AUTO_DEBIT'; mandate?: { reference: string; executionId: string } | null;
    approval: { required: false } | { required: true; reference: string; requestedBy: string | null; requestedAt: string | null;
      approvedBy: string | null; approvedAt: string | null };
    operationalDate: string; recordedAt: string;
  };
}

// --- 171: débitos automáticos de cuotas desde cuentas ------------------------------
export type AutoDebitMandateStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED' | 'EXPIRED' | 'REJECTED';
export type AutoDebitExecutionStatus = 'SCHEDULED' | 'RETRY_PENDING' | 'SUCCEEDED' | 'NOTHING_DUE' | 'FAILED' | 'CANCELLED' | 'REVERSED';
export type AutoDebitConsentMethod = 'SIGNED_FORM_DIGITIZED' | 'SIGNED_FORM_ARCHIVED';
export interface AutoDebitSettings {
  enabled: boolean; configured?: boolean; windowStart: string; windowEnd: string; retryIntervalMinutes: number; maxAttempts: number;
  weekendPolicy: 'SAME_DAY' | 'NEXT_BUSINESS_DAY'; includeOverdue: boolean; maxCatchUpDays: number; mandateApprovalRequired: boolean;
  /** 172: margen dentro de la ventana tras el cual una ejecución sin procesar levanta una alerta. */
  overdueAlertMinutes: number;
  version: number; updatedAt?: string | null; canConfigure?: boolean;
}
export interface AutoDebitSettingsInput extends Omit<AutoDebitSettings, 'configured' | 'updatedAt' | 'canConfigure'> { reason: string }
export interface AutoDebitAccountOption {
  accountId: string; accountNumber: string; productName: string; currency: string; branchName: string;
  status: AccountStatus; restriction: AccountRestriction; availableBalance: string; eligible: boolean; reasons: LoanPaymentAccountReason[];
}
export interface AutoDebitContext {
  loanId: string; loanNumber: string; currency: string; loanPayable: boolean; holderIdentified: boolean; commercialAvailable: boolean;
  settings: Pick<AutoDebitSettings, 'enabled' | 'configured' | 'mandateApprovalRequired' | 'windowStart' | 'windowEnd' | 'maxAttempts'
    | 'retryIntervalMinutes' | 'weekendPolicy' | 'includeOverdue'>;
  today: string; accounts: AutoDebitAccountOption[];
  documents: Array<{ id: string; title: string; documentType: string; version: number; createdAt: string }>;
  liveMandateId: string | null; canRegister: boolean;
}
export interface AutoDebitMandateInput {
  loanId: string; accountId: string; maxAmount: string | null; startDate: string; endDate: string | null;
  replacesMandateId: string | null; idempotencyKey: string; businessInstrumentId?: string | null;
  consent: { identityVerified: true; informed: true; method: AutoDebitConsentMethod; reference: string;
    evidenceDocumentId: string | null; archiveLocation: string | null; notes: string | null };
}
export interface AutoDebitMandate {
  id: string; accountId: string; accountNumber: string; loanId: string; loanNumber: string; clientId: string;
  holderFirstName: string | null; holderLastName: string | null; branchName: string; currency: string; scope: string;
  maxAmount: string | null; startDate: string; endDate: string | null; consentMethod: AutoDebitConsentMethod; consentReference: string;
  evidenceDocumentId: string | null; evidenceTitle: string | null; archiveLocation: string | null; consentNotes: string | null;
  identityDocumentType: string | null; identityDocumentLast4: string | null; requiresApproval: boolean; status: AutoDebitMandateStatus;
  registeredByName: string | null; registeredAt: string; decidedByName: string | null; decidedAt: string | null;
  decisionReason: string | null; suspendedByName: string | null; suspendedAt: string | null; suspensionReason: string | null;
  reactivatedAt: string | null; revokedByName: string | null; revokedAt: string | null; revocationReason: string | null;
  expiredAt: string | null; replacesMandateId: string | null; version: number; nextDueDate: string | null;
  lastExecutionStatus: AutoDebitExecutionStatus | null; replayed?: boolean;
  capabilities: { canApprove: boolean; canReject: boolean; canSuspend: boolean; canReactivate: boolean; canRevoke: boolean;
    selfApprovalBlocked: boolean };
}
export interface AutoDebitAttempt {
  executionId: string; attemptNo: number; outcome: string; amountDue: string | null; available: string | null;
  detail: string | null; worker: string | null; attemptedAt: string;
}
export interface AutoDebitExecution {
  id: string; mandateId: string; consentReference: string; loanId: string; loanNumber: string; accountId: string; accountNumber: string;
  holderFirstName: string | null; holderLastName: string | null; obligationDueDate: string; scheduledFor: string;
  status: AutoDebitExecutionStatus; attempts: number; maxAttempts: number; nextAttemptAt: string | null; lastOutcome: string | null;
  lastDetail: string | null; loanPaymentId: string | null; paymentId: string | null; receiptNumber: string | null;
  voucherNumber: string | null; amount: string | null; currency: string; createdAt: string; completedAt: string | null;
  attemptHistory: AutoDebitAttempt[];
}
export interface AutoDebitMandateDetail extends AutoDebitMandate {
  events: Array<{ fromStatus: string | null; toStatus: string; actorName: string | null; reason: string | null; recordedAt: string }>;
  executions: AutoDebitExecution[];
}
export interface AutoDebitMandatePage { items: AutoDebitMandate[]; total: number; page: number; pageSize: number }
export interface AutoDebitExecutionPage { items: AutoDebitExecution[]; total: number; page: number; pageSize: number }

// --- Excepciones de débitos automáticos: consulta y seguimiento (sin cobrar) -------
export type AutoDebitExceptionView = 'ATTENTION' | 'FAILED' | 'RESCHEDULED' | 'PENDING' | 'COMPLETED' | 'ALL';
export type AutoDebitFailureClass = 'TECHNICAL' | 'OPERATIONAL' | 'BUSINESS';
export type AutoDebitSituation = 'PENDING' | 'RESCHEDULED' | 'FAILED' | 'COMPLETED' | 'CLOSED';
export type AutoDebitObligationState = 'PAID' | 'PENDING' | 'UNKNOWN';
export interface AutoDebitFailure { failureClass: AutoDebitFailureClass; title: string; explanation: string; transient: boolean }
export interface AutoDebitNextStep { kind: 'NONE' | 'WAIT' | 'COLLECT_MANUALLY' | 'CONFIRM_RESULT' | 'REVIEW'; message: string }
export interface AutoDebitException {
  id: string; mandateId: string; loanId: string; loanNumber: string; accountId: string; accountNumber: string; clientId: string;
  holderName: string | null; branchId: string; branchName: string | null; obligationDueDate: string; scheduledFor: string;
  status: AutoDebitExecutionStatus; attempts: number; maxAttempts: number; nextAttemptAt: string | null; lastOutcome: string | null;
  lastDetail: string | null; receiptNumber: string | null; voucherNumber: string | null; amount: string | null; currency: string;
  updatedAt: string; completedAt: string | null; obligationState: AutoDebitObligationState; openAlertId: string | null;
  openAlertStatus: AutoDebitAlertStatus | null; situation: AutoDebitSituation; failure: AutoDebitFailure | null;
  requiresAttention: boolean; nextStep: AutoDebitNextStep;
}
export interface AutoDebitExceptionSummary { attention: number; failed: number; rescheduled: number; pending: number; completed: number }
export interface AutoDebitExceptionPage { items: AutoDebitException[]; total: number; page: number; pageSize: number;
  summary: AutoDebitExceptionSummary }
export interface AutoDebitExceptionNote { id: string; note: string; actorName: string | null; recordedAt: string }
export interface AutoDebitExceptionDetail extends AutoDebitException {
  version?: number;
  manualRetry?: {requestedAt:string;attemptNo:number;reason:string;actorName:string|null}|null;
  attemptHistory: Array<{ attemptNo: number; outcome: string; amountDue: string | null; available: string | null; detail: string | null;
    attemptedAt: string; failure: AutoDebitFailure | null }>;
  alerts: Array<{ id: string; kind: AutoDebitAlertKind; status: AutoDebitAlertStatus; resolution: string | null; version: number;
    lastRaisedAt: string; resolvedAt: string | null; resolutionNote: string | null }>;
  notes: AutoDebitExceptionNote[];
  capabilities: { canNote: boolean; canCollect: boolean; canRetry?: boolean };
}
export interface AutoDebitExceptionFilters { view?: AutoDebitExceptionView; branchId?: string; loanId?: string; clientId?: string;
  search?: string; from?: string; to?: string; page?: number; pageSize?: number }

// --- Alertas operativas de débitos automáticos (172) -------------------------------
export type AutoDebitAlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type AutoDebitAlertKind = 'FAILED_DEFINITIVE' | 'RETRIES_EXHAUSTED' | 'TECHNICAL_REPEATED' | 'OVERDUE_UNPROCESSED';
export type AutoDebitAlertView = 'PENDING' | 'FAILED' | 'EXHAUSTED' | 'TECHNICAL' | 'OVERDUE' | 'ATTENDED' | 'ALL';
export type AutoDebitAlertPriority = 'CRITICAL' | 'HIGH' | 'MEDIUM';
export interface AutoDebitAlert {
  id: string; kind: AutoDebitAlertKind; category: 'BUSINESS' | 'CONFIGURATION' | 'TECHNICAL' | 'PROCESSING';
  priority: AutoDebitAlertPriority; status: 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
  resolution: 'ATTENDED' | 'AUTO_CLEARED' | 'SUPERSEDED' | null; outcome: string | null; attempts: number; maxAttempts: number;
  occurrences: number; raisedAt: string; lastRaisedAt: string; updatedAt: string; version: number;
  acknowledgedAt: string | null; acknowledgedByName: string | null; resolvedAt: string | null; resolvedByName: string | null;
  resolutionNote: string | null; executionId: string; obligationDueDate: string; scheduledFor: string;
  executionStatus: AutoDebitExecutionStatus; nextAttemptAt: string | null; lastDetail: string | null; mandateId: string;
  loanId: string; loanNumber: string; accountId: string; accountNumber: string; branchId: string; branchName: string;
  /** Solo con permiso de clientes. */
  holderName: string | null; recommendedAction: string;
  capabilities: { canAcknowledge: boolean; canResolve: boolean };
}
export interface AutoDebitAlertSummary {
  pending: number; critical: number; failed: number; exhausted: number; technical: number; overdue: number; attended: number;
}
export interface AutoDebitAlertPage {
  items: AutoDebitAlert[]; total: number; page: number; pageSize: number; summary: AutoDebitAlertSummary;
}
export interface AutoDebitAlertDetail extends AutoDebitAlert {
  history: Array<{ version: number; event: string; fromStatus: string | null; toStatus: string; actorName: string | null;
    note: string | null; recordedAt: string }>;
  attemptHistory: Array<{ attemptNo: number; outcome: string; amountDue: string | null; available: string | null; detail: string | null;
    attemptedAt: string }>;
}

// --- Intereses de ahorro (173) --------------------------------------------------------
export type InterestDayCount = 'ACT_365F' | 'ACT_360';
export type InterestBalanceBasis = 'LEDGER' | 'LEDGER_LESS_HOLDS';
export type InterestPostingFrequency = 'MONTHLY' | 'QUARTERLY';
export type InterestSuspendedPolicy = 'ACCRUE' | 'PAUSE';
export interface InterestTerms {
  id: string; productId: string; remunerated: boolean; annualRate: string; dayCount: InterestDayCount;
  balanceBasis: InterestBalanceBasis; minBalance: string; postingFrequency: InterestPostingFrequency;
  suspendedPolicy: InterestSuspendedPolicy; taxTreatment: 'NO_WITHHOLDING_DECLARED' | null; taxBasis: string | null;
  effectiveFrom: string; status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED'; requestReason: string;
  requestedAt: string; requestedByName: string | null; decidedAt: string | null; decidedByName: string | null;
  decisionReason: string | null; cancelledAt: string | null; version: number; productName?: string;
  capabilities: { canDecide: boolean; canCancel: boolean; selfDecisionBlocked: boolean };
}
export interface ProductInterestTermsView {
  product: { id: string; name: string; accruesInterest: boolean }; today: string;
  current: InterestTerms | null; scheduled: InterestTerms[]; pending: InterestTerms[]; history: InterestTerms[];
  capabilities: { canRequest: boolean; canApprove: boolean };
}
export interface InterestTermsInput {
  remunerated: boolean; annualRate: string; dayCount: InterestDayCount; balanceBasis: InterestBalanceBasis; minBalance: string;
  postingFrequency: InterestPostingFrequency; suspendedPolicy: InterestSuspendedPolicy;
  taxTreatment: 'NO_WITHHOLDING_DECLARED' | null; taxBasis: string | null; effectiveFrom: string; reason: string;
  idempotencyKey: string;
}
export type InterestPostingStatus = 'PROCESSING' | 'CREDITED' | 'NO_INTEREST' | 'REVERSED';
export type InterestReversalStatus = 'PENDING' | 'PROCESSING' | 'EXECUTED' | 'REJECTED' | 'CANCELLED' | 'REVIEW_REQUIRED';
export interface InterestPosting {
  id: string; kind: 'REGULAR' | 'EARLY'; periodStart: string; periodEnd: string; amount: string; currency: string;
  status: InterestPostingStatus; creditedOn: string; voucherNumber: string | null; movementId: string | null;
  journalEntryNumber: string | null; createdAt: string; reversalId: string | null; reversalStatus: InterestReversalStatus | null;
  reversalVoucherNumber: string | null; reversalReason: string | null; reversalVersion: number | null;
  capabilities: { canRequestReversal: boolean; canDecideReversal: boolean; canCancelReversal: boolean };
}
export interface AccountInterestSummary {
  accountId: string; currency: string; today: string; remunerated: boolean; firstAccrualDay: string | null;
  currentTerms: InterestTerms | null; nextTerms: InterestTerms | null;
  /** Ya en el saldo de la cuenta. */
  creditedTotal: string; lastCreditedOn: string | null;
  /** Reconocido como gasto, todavía no acreditado: no es saldo ni disponible. */
  accruedPending: string;
  /** Calculado desde el último devengo hasta hoy: solo informativo. */
  estimatedSinceLastAccrual: string; estimatedFrom: string | null;
  nextCreditDate: string | null;
  blocked: { reason: string; message: string } | null;
  history: InterestPosting[]; total: number; page: number; pageSize: number;
  capabilities: { canSettle: boolean };
}
export interface PendingInterestReversal {
  id: string; postingId: string; accountId: string; accountNumber: string; amount: string; currency: string;
  status: InterestReversalStatus; reason: string; requestedAt: string; requestedByName: string | null; version: number;
  periodStart: string; periodEnd: string; voucherNumber: string;
  capabilities: { canDecide: boolean; canCancel: boolean };
}
export interface InterestVoucher {
  id: string; voucherNumber: string; documentType: 'ACCOUNT_INTEREST_CREDIT' | 'ACCOUNT_INTEREST_REVERSAL';
  snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_INTEREST_CREDIT' | 'ACCOUNT_INTEREST_REVERSAL'; voucherNumber: string; amount: string; currency: string;
    company: { name: string | null; taxIdType: string | null; taxId: string | null }; branch: { name: string | null };
    operator: { name: string | null; automatic: boolean }; journalEntryNumber: string; recordedAt: string;
    account: { accountNumber: string; productName: string; holderName: string | null; ledgerBalanceAfter: string };
    period: { start: string; end: string; kind?: 'REGULAR' | 'EARLY' };
    rates?: Array<{ annualRate: string; dayCount: InterestDayCount; days: number }>;
    originalVoucherNumber?: string; reason?: string; operationalDate: string; postingId: string; reversalId?: string;
  };
}

/** Read-only assessment, never a reservation or authorization to execute. */
export interface AccountOpeningContext {
  clientId: string; clientName?: string; branchName: string;
  items: Array<{ productId: string; eligible: boolean; code: string | null; message: string | null }>;
  capacity: { used: number; limit: number | null; remaining: number | null; canRequest: boolean };
}

// 187: cierre de una cuenta con saldo en un paso.
export type ClosingMethod = 'CASH' | 'TRANSFER';
export type ClosingStage = 'AWAITING_APPROVAL' | 'READY_TO_DELIVER' | 'READY_TO_CLOSE' | 'DELIVERY_ENDED'
  | 'COMPLETED' | 'CANCELLED' | 'PROCESSING';
export interface AccountClosing {
  id: string; accountId: string; accountNumber: string; method: ClosingMethod | 'NONE';
  destinationAccountId: string | null; destinationAccountNumber: string | null; amount: string; currency: string;
  requiresApproval: boolean; status: 'PENDING' | 'COMPLETED' | 'CANCELLED'; stage: ClosingStage;
  withdrawalId: string | null; withdrawalStatus: string | null; transferId: string | null; transferStatus: string | null;
  reason: string; requestedByName: string | null; requestedAt: string; completedAt: string | null;
  cancelledAt: string | null; cancelReason: string | null; version: number;
  capabilities: { canComplete: boolean; canCancel: boolean; approverCannotDeliver: boolean };
  replayed?: boolean;
}
export interface ClosingContext {
  accountId: string; accountNumber: string; version: number; status: string; restriction: string; currency: string;
  holderClientId: string | null; ledgerBalance: string; heldBalance: string | null; minimumBalance: string | null;
  pendingInterest: string; expectedAmount: string;
  holds: Array<{ id: string; kind: string; amount: string; reason: string; sourceType: string }>;
  blockers: string[];
  cash: { allowed: boolean; canDeliver: boolean; requiresApproval: boolean; approvalThreshold: string | null;
    maxPerOperation: string | null; maxPerDay: string | null };
  transfer: { allowed: boolean; enabled: boolean; canExecute: boolean; requiresApproval: boolean; approvalThreshold: string | null;
    maxPerOperation: string | null; destinations: Array<{ id: string; accountNumber: string; productName: string }> };
  openClosing: AccountClosing | null;
}
export interface ClosingInput {
  version: number; method: ClosingMethod; holderClientId: string; expectedAmount: string;
  destinationAccountId: string | null; cashSessionId: string | null; deliveredLines: DenominationLine[];
  reason: string; idempotencyKey: string; businessInstruction?: BusinessInstruction | null;
}
export interface ClosingCompleteInput {
  version: number; cashSessionId: string | null; deliveredLines: DenominationLine[]; idempotencyKey: string;
}

/** Comisión de mantenimiento mensual (188). */
export type FeeTermsStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type FeeChargeStatus = 'PROCESSING' | 'CHARGED' | 'WAIVED' | 'NOT_CHARGED_FUNDS' | 'NOT_CHARGED_STATUS' | 'REVERSED';
export type FeeRefundStatus = 'PENDING' | 'PROCESSING' | 'EXECUTED' | 'REJECTED' | 'CANCELLED';
export interface FeeTerms {
  id: string; productId: string; monthlyFee: string; waiverBalance: string | null; taxTreatment: 'EXEMPT_DOCUMENTED' | null;
  taxBasis: string | null; effectiveFrom: string; status: FeeTermsStatus; requestReason: string; requestedAt: string;
  requestedByName: string | null; decidedAt: string | null; decidedByName: string | null; decisionReason: string | null;
  version: number; productName?: string;
  capabilities: { canDecide: boolean; canCancel: boolean; selfDecisionBlocked: boolean };
}
export interface ProductFeeTermsView {
  today: string; firstAllowed: string; current: FeeTerms | null; next: FeeTerms | null; pending: FeeTerms[]; history: FeeTerms[];
  capabilities: { canRequest: boolean };
}
export interface FeeTermsInput {
  monthlyFee: string; waiverBalance: string | null; taxTreatment: 'EXEMPT_DOCUMENTED' | null; taxBasis: string | null;
  effectiveFrom: string; reason: string; idempotencyKey: string;
}
export interface FeeCharge {
  id: string; periodStart: string; periodEnd: string; fee: string; amount: string; currency: string; status: FeeChargeStatus;
  closingBalance: string; chargedOn: string; voucherNumber: string | null; refundId: string | null; refundStatus: FeeRefundStatus | null;
  refundReason: string | null; refundVersion: number | null; refundRequestedByName: string | null; refundVoucherNumber: string | null;
  capabilities: { canRequestRefund: boolean; canDecideRefund: boolean; canCancelRefund: boolean; selfDecisionBlocked: boolean };
}
export interface AccountFeesView {
  terms: { monthlyFee: string; waiverBalance: string | null; effectiveFrom: string } | null;
  total: number; page: number; pageSize: number; items: FeeCharge[];
}
export interface PendingFeeRefund {
  id: string; chargeId: string; accountId: string; accountNumber: string; amount: string; currency: string; reason: string;
  requestedAt: string; requestedByName: string | null; version: number; periodStart: string; voucherNumber: string;
  capabilities: { canDecide: boolean; selfDecisionBlocked: boolean };
}
export interface FeeVoucherDocument {
  documentType: 'ACCOUNT_FEE_CHARGE' | 'ACCOUNT_FEE_REFUND'; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_FEE_CHARGE' | 'ACCOUNT_FEE_REFUND'; voucherNumber: string; amount: string; currency: string;
    company: { name: string | null; taxIdType: string | null; taxId: string | null }; branch: { name: string | null };
    operator?: { name: string | null; automatic: boolean }; journalEntryNumber?: string;
    account: { accountNumber: string; productName: string; holderName: string | null; ledgerBalanceAfter: string };
    period?: { start: string; end?: string }; fiscal?: string; reason?: string; originalVoucherNumber?: string; operationalDate: string;
  };
}

/** 189: depósitos por transferencia bancaria y cheque. Registrar no acredita: otra persona confirma en el banco. */
export type BankDepositChannel = 'TRANSFER' | 'CHECK';
export type BankDepositStatus = 'RECEIVED' | 'PROCESSING' | 'CREDITED' | 'REJECTED' | 'RETURNED' | 'EXPIRED' | 'REVERSED';
export type BankDepositReversalStatus = 'PENDING' | 'PROCESSING' | 'EXECUTED' | 'REJECTED' | 'CANCELLED' | 'EXPIRED' | 'REVIEW_REQUIRED';
export interface BankDeposit {
  id: string; accountId: string; accountNumber: string; channel: BankDepositChannel; status: BankDepositStatus;
  bankAccountId: string; bankName: string; amount: string; currency: string; bankReference: string | null; valueDate: string;
  payerName: string; payerDocument: string | null; payerBank: string | null; checkAccount: string | null; checkNumber: string | null;
  note: string | null; representedOf: string | null; expiresAt: string; registeredAt: string; registeredByName: string | null;
  confirmedAt: string | null; confirmedByName: string | null; bankConfirmation: string | null; closedAt: string | null;
  closedByName: string | null; closeReason: string | null; operationalDate: string | null; voucherNumber: string | null; version: number;
  holderName: string | null; reversalId: string | null; reversalStatus: BankDepositReversalStatus | null; reversalVersion: number | null;
  reversalReviewReason: string | null; reversalVoucherNumber: string | null;
  capabilities: { canConfirm: boolean; selfConfirmationBlocked: boolean; canReject: boolean; canReturn: boolean; canRequestReversal: boolean;
    canDecideReversal: boolean; canCancelReversal: boolean; selfReversalDecisionBlocked: boolean };
}
export interface AccountBankDepositsView {
  total: number; page: number; pageSize: number; inTransit: { count: number; amount: string }; items: BankDeposit[];
}
export interface BankDepositContext {
  accountId: string; accountNumber: string; currency: string; branchId: string; branchName: string; holderClientId: string | null;
  pendingDays: number; bankAccounts: Array<{ id: string; name: string; glAccountCode: string }>;
  returnedChecks: Array<{ id: string; payerBank: string; checkNumber: string; amount: string; returnedAt: string }>;
}
export interface BankDepositInput {
  channel: BankDepositChannel; bankAccountId: string; amount: string; bankReference: string | null; valueDate: string; payerName: string;
  payerDocument: string | null; payerBank: string | null; checkAccount: string | null; checkNumber: string | null; note: string | null;
  representedOf: string | null; idempotencyKey: string;
}
export interface PendingBankDepositReversal {
  id: string; bankDepositId: string; accountId: string; accountNumber: string; amount: string; currency: string;
  status: BankDepositReversalStatus; reason: string; evidence: string; reviewReason: string | null; requestedAt: string;
  requestedByName: string | null; expiresAt: string; version: number; channel: BankDepositChannel; voucherNumber: string | null;
  capabilities: { canDecide: boolean; canCancel: boolean; selfDecisionBlocked: boolean };
}
export interface BankDepositVoucherDocument {
  documentType: 'ACCOUNT_BANK_DEPOSIT' | 'ACCOUNT_BANK_DEPOSIT_REVERSAL'; voucherNumber: string; snapshotSha256: string; issuedAt: string;
  snapshot: {
    documentType: 'ACCOUNT_BANK_DEPOSIT' | 'ACCOUNT_BANK_DEPOSIT_REVERSAL'; voucherNumber: string; channel: BankDepositChannel;
    amount: string; currency: string; company?: { name: string | null; taxIdType: string | null; taxId: string | null };
    branch?: { name: string | null }; operator?: { name: string | null }; journalEntryNumber?: string;
    account: { accountNumber: string; productName?: string; ledgerBalanceAfter: string };
    bank?: { name: string }; bankReference?: string | null; valueDate?: string;
    payer?: { name: string; document: string | null; bank: string | null }; check?: { account: string | null; number: string } | null;
    bankConfirmation?: string; originalVoucherNumber?: string; reason?: string; operationalDate: string;
  };
}

export interface StatementCandidate {id:string;version:number;amount:string;currency:string;date:string;canConfirm:boolean}
export interface StatementReview {id:string;credits:{id:string;transactionId:string;date:string;amount:string;currency:string;reference:string;usedBy:string|null;classification:string;candidates:StatementCandidate[]}[]}

/** Panel de Cuentas de ahorro (2026-11-13): indicadores y series agregados en PostgreSQL; solo consulta. */
export interface AccountsDashboardFilters { from: string; to: string; productId?: string; branchId?: string; currency?: string }
export interface AccountsDashboardSeriesPoint {
  start: string; end: string; deposits: string; withdrawals: string; reversals: string; netCapture: string; balance: string; newAccounts: number;
}
export interface AccountsDashboardDimension {
  id: string; name: string; accounts: number; fundedAccounts: number; newAccounts: number; balance: string;
  deposits: string; withdrawals: string; netCapture: string;
}
export interface AccountsDashboardPending { count: number; amount: string }
export interface AccountsDashboardBlock {
  currency: string;
  balance: { opening: string; closing: string; change: string };
  accounts: { total: number; funded: number; active: number; suspended: number; pendingApproval: number; dormant: number; approachingDormancy: number; opened: number };
  period: { deposits: string; depositReversals: string; withdrawals: string; withdrawalReversals: string; netCapture: string };
  interest: { credited: string; reversed: string; netCredited: string; accruedPending: string };
  fees: { charged: string; refunded: string; netCharged: string };
  bridge: { opening: string; captureNet: string; transfers: string; loanPayments: string; interest: string; fees: string; other: string; closing: string };
  pending: { withdrawals: AccountsDashboardPending; transfers: AccountsDashboardPending; bankDepositsInTransit: AccountsDashboardPending };
  series: AccountsDashboardSeriesPoint[];
  byProduct: AccountsDashboardDimension[];
  byBranch: AccountsDashboardDimension[];
}
export interface AccountsDashboard {
  from: string; to: string; asOf: string; bucket: 'day' | 'week' | 'month'; currencies: string[]; blocks: AccountsDashboardBlock[];
}

// --- K5-B: firmantes de empresas titulares --------------------------------------
export type BusinessAct = 'ACCOUNT_WITHDRAW' | 'ACCOUNT_TRANSFER' | 'ACCOUNT_CLOSE';
export interface BusinessInstruction { signerInstrumentIds: string[]; evidenceId: string }
export interface BusinessAuthorities {
  company: boolean; operationsEnabled: boolean;
  signers: { id: string; title: string; name: string; acts: string[]; maxAmount: string | null; currency: string;
    validUntil: string | null; signatureMode: 'INDIVIDUAL' | 'JOINT'; requiredSignatures: number }[];
  mandates: { id: string; title: string; loanId: string | null; maxAmount: string | null; validUntil: string | null }[];
  documents: { id: string; title: string }[];
}
