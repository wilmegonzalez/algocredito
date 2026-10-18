/**
 * Cuentas de Clientes, fase 1 (schema 160): contrato del backend.
 *
 * No hay operaciones monetarias: saldo y disponible llegan siempre como
 * '0.00' con `monetaryOperations: 'NOT_IMPLEMENTED'`. La pantalla no calcula
 * ni edita saldos.
 */
export type AccountProductType = 'SAVINGS_DEMAND' | 'CUSTOMER_BALANCE' | 'CURRENT_ACCOUNT' | 'TERM_DEPOSIT' | 'INTERNAL_ACCOUNT';
export type AccountStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED' | 'CLOSED';
export type AccountRestriction = 'NONE' | 'NO_DEBITS' | 'NO_CREDITS' | 'TOTAL';
export type DueDiligenceLevel = 'SIMPLIFIED' | 'STANDARD' | 'ENHANCED';
export type MonetaryOperations = 'NOT_IMPLEMENTED';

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
}

export interface CustomerAccount {
  id: string; accountNumber: string | null; status: AccountStatus; restriction: AccountRestriction; currency: string;
  productId: string; productType: AccountProductType; productCode: string; productName: string; productVersion: number;
  requiresOpeningApproval: boolean; family: string; branchName: string; requestedBy: string; requestedAt: string;
  requestReason: string | null; decidedAt: string | null; decisionReason: string | null; activatedAt: string | null;
  closedAt: string | null; closeReason: string | null; version: number;
  holderClientId: string | null; holderFirstName: string | null; holderLastName: string | null;
  ledgerBalance: '0.00'; availableBalance: '0.00'; balanceSource: 'NO_MOVEMENTS'; monetaryOperations: MonetaryOperations;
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
  ledgerBalance: '0.00'; availableBalance: '0.00'; monetaryOperations: MonetaryOperations;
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
