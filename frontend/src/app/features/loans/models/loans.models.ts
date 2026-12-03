import type { LoanContractTemplate, LoanContractTemplateVersion } from '../../../shared/models/loan-contract-template.models';

export type { LoanContractTemplate, LoanContractTemplateVersion };

import type { PaymentClassification } from '../../../shared/models/payment.models';

export type LoanFrequency = 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';

/** Lo que se envía a `POST /loans/simulate`. */
export interface LoanSimulationRequest {
  productId: string;
  principal: number;
  /** Sin ella el servidor simula con la tasa del producto. */
  annualInterestRate?: number;
  installmentCount: number;
  frequency: LoanFrequency;
}

/**
 * Simulación del alta, tal como la calcula el servidor con el mismo motor
 * que después genera el cronograma. Es lo que se enseña antes de crear: la
 * pantalla no vuelve a calcular ninguna cifra.
 */
export interface LoanSimulation {
  assessmentCapture?: string;
  product: {
    id: string;
    name: string;
    annualInterestRate: number;
    minimumInterestRate: number | null;
    maximumInterestRate: number | null;
    calculationMethod: string;
  };
  annualInterestRate: number;
  interestRateSource: 'PRODUCT' | 'RANGE' | 'OVERRIDE';
  principal: number;
  installmentCount: number;
  frequency: LoanFrequency;
  currency: string;
  operationalDate: string;
  firstPaymentDate: string;
  charges: Array<{ description: string; amount: number }>;
  summary: {
    firstInstallment: number;
    regularInstallment: number;
    totalInterest: number;
    totalCharges: number;
    totalPayable: number;
  };
  schedule: Array<{
    installmentNumber: number;
    dueDate: string;
    principalAmount: number;
    interestAmount: number;
    totalAmount: number;
  }>;
}

export type LoanStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED_PENDING_DOCUMENTS'
  | 'READY_FOR_DISBURSEMENT'
  | 'DISBURSED'
  | 'ACTIVE'
  | 'PAID'
  | 'DEFAULTED'
  | 'REJECTED'
  | 'CANCELED';

export interface Loan {
  id: string;
  loanNumber: string;
  clientId: string;
  clientName: string;
  currency: string;
  principal: number;
  annualInterestRate: number;
  installmentCount: number;
  frequency: LoanFrequency;
  totalPayable: number;
  totalInterest: number;
  amountPaid: number;
  balance: number;
  status: LoanStatus;
  assignedToId?: string;
  /** Quien creó la solicitud: decide si quien consulta puede revisarla. */
  createdById?: string;
  /**
   * Por qué quien consulta no podría aprobarla, según la misma regla que
   * aplica la revisión en el backend: la creó, modificó sus condiciones o no
   * consta quién lo hizo. `null`: puede aprobarla si tiene el permiso.
   */
  reviewRestriction?: LoanReviewRestriction | null;
  originBranchId?: string;
  originBranchName?: string;
  servicingBranchId?: string;
  servicingBranchName?: string;
  disbursementDate?: string | null;
  plannedFirstPaymentDate?: string;
  nextPaymentDate?: string | null;
  productId?: string;
  productName?: string;
}

export interface LoanProductRequirement {
  code: string;
  label: string;
  minimum: number;
  required: boolean;
}

export interface LoanProduct {
  id: string;
  name: string;
  description?: string;
  minimumAmount: number;
  maximumAmount: number;
  /** Con rango, es la tasa sugerida. Sin rango, la única posible. */
  annualInterestRate: number;
  /*
   * Las dos en null significan tasa fija: no se puede elegir otra.
   *
   * Opcionales además de anulables porque una respuesta cacheada de antes de
   * la 087 no las trae. El código las lee siempre con `?? null`, que es la
   * misma respuesta para «no vino» y para «no hay rango».
   */
  minimumInterestRate?: number | null;
  maximumInterestRate?: number | null;
  calculationMethod: 'FRENCH_AMORTIZATION' | 'FLAT_INTEREST';
  minimumInstallments: number;
  maximumInstallments: number;
  allowedFrequencies: LoanFrequency[];
  gracePeriodDays: number;
  /*
   * En FLAT es un porcentaje del saldo vencido que se cobra una vez. En DAILY
   * es una tasa anual que se prorratea por día de atraso. El mismo número
   * significa cosas muy distintas en cada modo.
   */
  lateFeePercent: number;
  lateFeeMode?: 'FLAT' | 'DAILY' | null;
  fixedPenalty: number;
  charges: Array<{ name: string; kind: 'FIXED' | 'PERCENT'; value: number; category?: string }>;
  requiredGuarantees: LoanProductRequirement[];
  requiredDocuments: LoanProductRequirement[];
  approvalRules: {
    minimumApprovals: number;
    requireOwnerAbove?: number | null;
  };
  isActive: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface LoanClientOption {
  id: string;
  firstName: string;
  lastName: string;
  /** K0/K4-A: nombre visible que entrega el servidor y razón social de una empresa. */
  name?: string;
  legalName?: string | null;
  partyType?: 'PERSON' | 'COMPANY';
  documentNumber?: string;
  phone: string;
}

export interface LoanClientOptionsResponse {
  items: LoanClientOption[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  selected: LoanClientOption | null;
  operationalDate: string;
  suggestedFirstPaymentDate: string;
}

export interface Installment {
  id: string;
  installmentNumber: number;
  dueDate: string;
  principalAmount: number;
  interestAmount: number;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  balanceAfter: number;
  status: string;
  paidAt?: string;
  isOverdue: boolean;
  /**
   * Mora exigible sobre esta cuota a la fecha operativa.
   *
   * Va aparte del saldo porque no es parte de la cuota: es una penalidad
   * sobre ella. Confundirlas es lo que hacía que la ficha dijera «MORA
   * RD$ 1,531.32» —el saldo vencido— mientras la tabla decía 4,53.
   */
  lateFeeOutstanding?: number;
}

export type AmortizationView = 'ORIGINAL' | 'CURRENT' | 'EXECUTION';

export type AmortizationStatus =
  | 'PENDING'
  | 'UPCOMING'
  | 'DUE_TODAY'
  | 'PAID'
  | 'PARTIAL'
  | 'OVERDUE'
  | 'RESTRUCTURED'
  | 'REVERSED'
  | 'CANCELED';

export interface AmortizationMovement {
  id: string;
  paymentId: string;
  receiptNumber: string;
  paymentDate: string;
  operationalDate: string;
  paymentType: string;
  classification: string;
  status: 'CONFIRMED' | 'VOIDED';
  amount: number;
  principalAmount: number;
  interestAmount: number;
  lateFeeAmount: number;
  chargesAmount: number;
  otherAmount: number;
  receivedBy: string;
  voidedAt?: string | null;
  voidReason?: string | null;
}

export interface AmortizationItem {
  id: string;
  installmentNumber: number;
  dueDate: string;
  openingPrincipalBalance: number;
  scheduledPrincipal: number;
  scheduledInterest: number;
  scheduledCharges: number;
  lateFeeAccrued: number;
  /** Mora ya perdonada sobre esta cuota. */
  lateFeeWaived?: number;
  /** Mora que sigue exigible: causada menos cobrada menos perdonada. */
  lateFeeOutstanding: number;
  scheduledTotal: number;
  paidAmount: number;
  paidPrincipal: number;
  paidInterest: number;
  paidLateFee: number;
  paidCharges: number;
  remainingAmount: number;
  principalBalanceAfter: number;
  lastPaymentAt?: string | null;
  daysOverdue: number;
  status: AmortizationStatus;
  isPartial: boolean;
  isOverdue: boolean;
  movements: AmortizationMovement[];
}

export interface AmortizationResponse {
  loan: {
    id: string;
    loanNumber: string;
    clientId: string;
    clientName: string;
    currency: string;
    status: LoanStatus;
    operationalDate: string;
    termsRevision: number;
  };
  view: AmortizationView;
  availableViews: Array<{
    code: AmortizationView;
    label: string;
    description: string;
  }>;
  filters: {
    status: AmortizationStatus | null;
    from: string | null;
    to: string | null;
  };
  items: AmortizationItem[];
  totals: Record<string, number>;
  unfilteredTotals: Record<string, number>;
  versions: Array<{
    id: string;
    version: number | null;
    type: string;
    label: string;
    status?: string;
    reason?: string;
    effectiveAt: string;
    sourceLoanId?: string;
    sourceLoanNumber?: string;
    resultingLoanId?: string;
    resultingLoanNumber?: string;
  }>;
  loanMovements: Array<{
    paymentId: string;
    receiptNumber: string;
    amount: number;
    paymentDate: string;
    operationalDate: string;
    principalStrategy: string;
    classification: string;
    status: 'CONFIRMED' | 'VOIDED';
    receivedBy: string;
  }>;
}

export interface PaymentAllocation {
  installmentId: string | null;
  installmentNumber: number;
  amount: number;
}

export interface LoanPaymentHistory {
  id: string;
  receiptNumber: string;
  amount: number;
  currency: string;
  paymentDate: string;
  method: string;
  paymentType: 'INSTALLMENT' | 'PRINCIPAL';
  principalStrategy?: 'REDUCE_TERM' | 'REDUCE_PAYMENT';
  reference?: string;
  notes?: string;
  receivedBy: string;
  idempotencyKey?: string;
  deviceId?: string;
  latitude?: number;
  longitude?: number;
  evidenceUrls?: string[];
  status?: 'CONFIRMED' | 'VOIDED';
  voidedAt?: string;
  voidedBy?: string;
  voidReason?: string;
  classification?: PaymentClassification;
  operationalDate?: string;
  balanceBefore?: number;
  balanceAfter?: number;
  allocations: PaymentAllocation[];
}

export interface LoanDetail extends Loan {
  clientPartyType?: 'PERSON' | 'COMPANY';
  productSnapshot?: Record<string, unknown>;
  phone: string;
  firstPaymentDate?: string | null;
  plannedFirstPaymentDate: string;
  purpose?: string;
  guarantees: unknown[];
  charges: unknown[];
  termsRevision: number;
  approvedAt?: string;
  approvedBy?: string;
  approvalReason?: string;
  disbursedAt?: string;
  disbursedBy?: string;
  disbursementId?: string;
  statusReason?: string;
  createdAt: string;
  operationalDate: string;
  principalRemaining: number;
  installments: Installment[];
  payments: LoanPaymentHistory[];
  readiness: LoanReadiness | null;
}

export type GuaranteeKind = 'GUARANTOR' | 'COLLATERAL';
export interface GuaranteeOption {
  id: string;
  label: string;
  detail: string | null;
  validationStatus: 'PENDING' | 'VALIDATED' | 'REJECTED';
}
export interface GuaranteeObligation {
  id: string;
  loanNumber: string;
  status: string;
  isActive: boolean;
  linkedAt: string;
  archivedAt: string | null;
}
export interface GuaranteePage<T> {
  items: T[];
  page: number;
  hasMore: boolean;
}

export interface LoanGuarantees {
  loanId: string;
  guarantors: Array<{
    linkId: string;
    id: string;
    firstName: string;
    lastName: string;
    documentType: string;
    documentNumber: string;
    phone: string;
    email?: string;
    issuingCountry?: string | null;
    address?: string | null;
    occupation?: string | null;
    validatedAt?: string | null;
    validationNotes?: string | null;
    monthlyIncome?: number;
    relationshipToClient: string;
    conditions: Record<string, unknown>;
    requiredByProduct: boolean;
    validationStatus: 'PENDING' | 'VALIDATED' | 'REJECTED';
    isActive: boolean;
    linkedAt?: string;
    archivedAt?: string | null;
    archiveReason?: string | null;
  }>;
  collateral: Array<{
    linkId: string;
    id: string;
    assetType: string;
    description: string;
    estimatedValue: number;
    ownerName: string;
    guarantorId?: string | null;
    validatedAt?: string | null;
    validationNotes?: string | null;
    ownershipReference?: string;
    validationStatus: 'PENDING' | 'VALIDATED' | 'REJECTED';
    conditions: Record<string, unknown>;
    requiredByProduct: boolean;
    isActive: boolean;
    linkedAt?: string;
    archivedAt?: string | null;
    archiveReason?: string | null;
  }>;
  documents: Array<{
    id: string;
    targetType: 'GUARANTOR' | 'COLLATERAL';
    targetId: string;
    documentType: string;
    title: string;
    version: number;
    isActive: boolean;
    createdAt: string;
    originalName: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
    createdBy: string;
    archivedAt?: string | null;
    archiveReason?: string | null;
  }>;
}

export interface LoanWorkout {
  id: string;
  workoutType: 'RESTRUCTURING' | 'REFINANCING';
  status: string;
  reason: string;
  previousSnapshot: Record<string, unknown>;
  proposedSnapshot: Record<string, unknown>;
  proposedSchedule: Array<Record<string, unknown>>;
  signedDocumentId?: string;
  documentNumber?: string;
  documentVersion?: number;
  documentSha256?: string;
  documentGeneratedAt?: string;
  resultingLoanId?: string;
  requestedBy: string;
  requestedById?: string;
  requestedAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewReason?: string;
  appliedAt?: string;
}

export interface LoanReadiness {
  ready: boolean;
  missingRequirements: Array<
    'IDENTITY_DOCUMENT' | 'SIGNED_CONTRACT' | 'SIGNED_CONTRACT_COPY'
    | 'PRODUCT_GUARANTEES' | 'PRODUCT_DOCUMENTS'
  >;
  identityDocumentComplete: boolean;
  signedContractComplete: boolean;
  signedContractCopyComplete: boolean;
  productGuaranteesComplete: boolean;
  productDocumentsComplete: boolean;
}

export interface LoanContract {
  id: string;
  contractNumber: string;
  contractVersion: number;
  templateVersion: number;
  termsRevision: number;
  pdfSha256: string;
  status: 'GENERATED' | 'SIGNED' | 'SUPERSEDED';
  generatedAt: string;
  generatedBy?: string;
  signedByName?: string;
  signedMethod?: string;
  signedAt?: string;
  signedRecordedBy?: string;
  hasSignedCopy?: boolean;
  signedCopy?: {
    originalName: string;
    mimeType: string;
    byteSize: number;
    sha256: string;
  } | null;
  isArchived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
}

export interface LoanDocument {
  id: string;
  source: 'GENERATED_CONTRACT' | 'SIGNED_CONTRACT' | 'ADDENDUM' | 'ADDITIONAL';
  contractId?: string;
  contractNumber?: string;
  title: string;
  version: number;
  createdAt: string;
  createdBy?: string;
  signatureStatus: 'NOT_APPLICABLE' | 'PENDING' | 'SIGNED';
  integritySha256: string;
  mimeType: string;
  originalName: string;
  byteSize?: number;
  isArchived: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archiveReason?: string;
}


/**
 * Plantilla de contrato de la empresa.
 *
 * El cuerpo es texto con marcadores `{{campo}}` que se sustituyen al generar
 * cada contrato. Las plantillas no se modifican: publicar una nueva desactiva
 * la anterior y sube la versión, de modo que un contrato firmado siempre
 * puede reconstruirse con el texto exacto que se firmó.
 */

/** Página de préstamos que devuelve `GET /api/loans`. */
export interface LoansPage {
  items: Loan[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

/** Una entrada del historial de cambios de tasa de un préstamo. */
export interface LoanInterestRateChange {
  id: string;
  previousRate: number;
  newRate: number;
  /** Desde cuándo rige la tasa nueva. */
  effectiveFrom: string;
  reason: string;
  /** Capital que quedaba por amortizar cuando se recalculó. */
  outstandingPrincipal: number;
  replacedInstallments: number;
  appliedAt: string;
  appliedByName: string | null;
}

export interface LoanInterestRateChangeResult extends LoanInterestRateChange {
  loanId: string;
  loanNumber: string;
  currency: string;
  interestRateSource: 'PRODUCT' | 'RANGE' | 'OVERRIDE';
  /** Cuotas anteriores a la vigencia que quedaron intactas. */
  keptInstallments: number;
  totalInterest: number;
  totalPayable: number;
}

/** Motivo por el que una persona no aprueba un préstamo (lo decide el backend). */
export type LoanReviewRestriction = 'CREATOR' | 'MATERIAL_EDITOR' | 'EVIDENCE_INCOMPLETE';

/** K4-A: tipos de cliente que admite un producto. Sin revisión, solo personas naturales. */
export interface LoanProductEligibility {
  current: { revision: number; partyTypes: ('PERSON' | 'COMPANY')[]; reason: string | null; changedAt: string | null; changedByName: string | null };
  history: { revision: number; partyTypes: string[]; reason: string; changedAt: string; changedByName: string }[];
  canManage: boolean; companyLoansEnabled: false;
}

/** K4-B · requisitos de una empresa para solicitar o desembolsar. La API decide; la pantalla los muestra. */
export interface BusinessGateCheck { code: string; status: 'PASS' | 'WARN' | 'FAIL' | 'NOT_APPLICABLE'; detail: string }
export interface BusinessGatesReadiness {
  clientId: string; financialOperationsEnabled: boolean; ready: boolean; preparedForK4B: boolean;
  checks: BusinessGateCheck[]; checksSha256: string; policy: { versionId: string; version: number } | null;
}
export interface BusinessContractSignatures {
  contractId: string; contractVersion: number; status: string; canRecord: boolean; legalValidityNotice: string;
  signatures: { id: string; contractVersion: number; signerName: string; method: string; signedAt: string; evidenceSha256: string; recordedByName: string }[];
  representatives: { powerId: string; name: string; signatureMode: 'INDIVIDUAL' | 'JOINT'; requiredSignatures: number; signed: boolean }[];
  requirement: { satisfied: boolean; signers: number; required: number; mode: 'INDIVIDUAL' | 'JOINT' | null };
}
