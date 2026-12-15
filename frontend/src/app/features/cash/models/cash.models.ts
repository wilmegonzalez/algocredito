export type CashSessionStatus =
  | 'PENDING_FUNDING'
  | 'OPEN'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'APPROVED'
  | 'REJECTED'
  | 'REOPENED'
  | 'CLOSED'
  | 'CANCELLED';

export interface CashRegister {
  id: string;
  branchId: string;
  branchName: string;
  code: string;
  name: string;
  registerType: 'PHYSICAL' | 'VIRTUAL';
  currency: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  isDefault: boolean;
  hasActiveSession: boolean;
  hasActiveCashierAssignment: boolean;
}

export interface CashSession {
  id: string;
  sessionCode?: string;
  branchId: string;
  branchName: string;
  cashRegisterId: string;
  cashRegisterName: string;
  responsibleUserId: string;
  responsibleUser: string;
  currency: string;
  operationalDate: string;
  openingAmount: number;
  openedAt: string;
  status: CashSessionStatus;
  submittedAt?: string | null;
  reviewedAt?: string | null;
  closedAt?: string | null;
  lastActivityAt?: string | null;
}

export interface CashCashierAssignment {
  id: string;
  branchId: string;
  branchName: string;
  vaultId: string;
  cashRegisterId: string;
  cashRegisterName: string;
  cashRegisterCode: string;
  cashRegisterStatus: string;
  currency: string;
  cashierUserId: string;
  cashierName: string;
  operationallyEligible?: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  assignedByUserId: string;
  assignedBy: string;
  assignedAt: string;
  disabledByUserId?: string | null;
  disabledBy?: string | null;
  disabledAt?: string | null;
  disabledReason?: string | null;
  latestSession: {
    id: string;
    status: CashSessionStatus;
    operationalDate: string;
    openedAt: string;
    lastActivityAt: string;
  } | null;
}

export interface CashSessionsResponse {
  items: CashSession[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CashSessionSubmissionResult {
  closedDirectly?: boolean;
  id?: string;
  revision?: number;
  status?: string;
  expectedTotal?: number | string;
  declaredTotal?: number | string;
  differenceTotal?: number | string;
  submittedAt?: string | null;
  closedAt?: string | null;
}

export interface CashPaymentMethod {
  code: string;
  name: string;
  requiresReference: boolean;
  requiresEvidence: boolean;
  producesPhysicalCash: boolean;
  requiresBankReconciliation: boolean;
  allowsDeferredConfirmation: boolean;
  isActive: boolean;
}

export interface EligibleCashSessions {
  items: Array<{
    id: string;
    cashRegisterId: string;
    cashRegisterName: string;
    branchId: string;
    branchName: string;
    currency: string;
    operationalDate: string;
    status: CashSessionStatus;
  }>;
  sessionRequired: boolean;
  canOperateDirect: boolean;
  method: CashPaymentMethod;
}

export interface CashSessionPayment {
  id: string;
  receiptNumber: string;
  clientName: string;
  loanNumber: string;
  method: string;
  amount: number;
  currency: string;
  cashLinkStatus: string;
}

export interface CashSessionDetail {
  handoff?: {
    amountDue: number;
    officerName: string | null;
    custodyId?: string | null;
    custodyOfficerUserId?: string | null;
    custodyStatus: string | null;
    pendingTransfer?: boolean;
    confirmedReturn?: boolean;
    pendingDelivery: { id: string; direction: string; officerUserId: string; cashierUserId: string; registeredByUserId?: string } | null;
  } | null;
  session: CashSession & {
    openedBy?: string;
    registerType?: string;
    closingReason?: string | null;
    rejectionReason?: string | null;
    reopenReason?: string | null;
  };
  summary: Array<{
    code: string;
    name: string;
    paymentCount: number;
    expectedAmount: number;
    paymentAmount: number;
    openingAmount: number;
    movementAmount: number;
    /**
     * Entregas y devoluciones de custodia confirmadas durante la jornada.
     *
     * El fondo adicional que el oficial entrega a media mañana y el exceso
     * que el cajero le devuelve son efectivo real que entra y sale de la
     * gaveta; van aparte de la apertura y de los movimientos sueltos para que
     * el esperado se pueda leer y no solo creer.
     */
    custodyAmount: number;
    requiresReference: boolean;
    requiresEvidence: boolean;
    requiresBankReconciliation: boolean;
  }>;
  payments: CashSessionPayment[];
  movements: Array<{
    id: string;
    movementType: string;
    direction: 'INFLOW' | 'OUTFLOW';
    category: string;
    amount: number;
    currency: string;
    reason: string;
    status: 'POSTED' | 'REVERSED';
    createdBy: string;
    createdAt: string;
  }>;
  denominationInventory: Array<{
    denominationId: string;
    faceValue: number;
    kind: 'BILL' | 'COIN';
    currency: string;
    expectedQuantity: number;
  }>;
  closures: Array<{
    id: string;
    revision: number;
    status: string;
    expectedTotal: number;
    declaredTotal: number;
    differenceTotal: number;
    paymentCount: number;
    submittedAt: string;
    lines: Array<{
      method: string;
      expectedAmount: number;
      declaredAmount: number;
      differenceAmount: number;
      status: string;
    }>;
  }>;
  evidence: Array<{
    id: string;
    purpose: 'PAYMENT' | 'CLOSURE' | 'MOVEMENT' | 'DIFFERENCE' | 'DEPOSIT' | 'OTHER';
    method: string | null;
    status: 'STAGED' | 'ATTACHED';
    paymentId: string | null;
    originalName: string;
    mimeType: string;
    byteSize: number;
    malwareScanStatus: string;
    createdAt: string;
  }>;
}

export interface CashDailySummary {
  operationalDate: string;
  currentOperationalDate: string;
  branchId: string | null;
  currencies: Array<{
    currency: string;
    total: number;
    paymentCount: number;
    paymentsWithoutSession: number;
    latePayments: number;
    openSessions: number;
    pendingSessions: number;
    pendingDifferences: number;
    shortages: string;
    overages: string;
    pendingDeposits: number;
    reversals: number;
  }>;
  breakdown: {
    branches: CashDailyBreakdown[];
    users: CashDailyBreakdown[];
    methods: CashDailyBreakdown[];
    registers: CashDailyBreakdown[];
    channels: CashDailyBreakdown[];
  };
}

export interface CashDailyBreakdown {
  dimension: 'BRANCH' | 'USER' | 'METHOD' | 'REGISTER' | 'CHANNEL';
  key: string;
  name: string;
  currency: string;
  paymentCount: number;
  total: number;
}

// --- Bóveda, custodia del oficial, denominaciones y entregas --------------

export interface CashDenomination {
  id: string;
  currency: string;
  faceValue: number;
  kind: 'BILL' | 'COIN';
  isActive: boolean;
}

export interface CashDenominationLine {
  denominationId: string;
  quantity: number;
}

export interface CashCustodyPolicy {
  id: string;
  version: number;
  officerAllocationPercent: string;
  changeReason: string;
  createdBy: string;
  createdAt: string;
}

export interface CashVault {
  canOpenCustodyForActor?: boolean;
  dayStatus?: 'OPEN' | 'CLOSED' | 'NOT_OPEN';
  dayDate?: string;
  closingBlockers?: { openSessions: number; openCustodies: number; pendingDeliveries: number; pendingTransfers: number; openDifferences: number } | null;
  id: string;
  branchId: string;
  branchName: string;
  currency: string;
  status: 'ACTIVE' | 'INACTIVE';
  balance: number;
  activeCustodyId: string | null;
}

export interface CashOfficerCustody {
  id: string;
  branchId: string;
  branchName: string;
  vaultId?: string;
  officerUserId: string;
  officerName: string;
  currency: string;
  operationalDate: string;
  custodyCode: string;
  vaultBalanceAtOpen: number;
  allocationPercent: number;
  allocatedAmount: number;
  status: CashSessionStatus;
  openedAt: string;
  submittedAt?: string | null;
  reviewedAt?: string | null;
  closedAt?: string | null;
  closingReason?: string | null;
  rejectionReason?: string | null;
  reopenedAt?: string | null;
  reopenReason?: string | null;
}

export interface CashCustodyAvailable {
  allocatedAmount: number;
  deliveredOrPending: number;
  pendingConfirmation: number;
  returnedByCashiers: number;
  remainingCash: number;
}

export interface CashCustodyDetail {
  blockers?: {
    sessions: Array<{ id: string; status: string; operationalDate: string; registerName: string; cashierName: string }>;
    openSessions: number;
    pendingDeliveries: number;
    pendingTransfers: number;
  };
  custody: CashOfficerCustody;
  available: CashCustodyAvailable;
  closures: Array<{
    id: string;
    revision: number;
    status: string;
    expectedTotal: number;
    declaredTotal: number;
    differenceTotal: number;
    submittedAt: string;
    reviewedAt?: string | null;
    reviewReason?: string | null;
    lines: Array<{
      denominationId: string;
      faceValue: number;
      kind: string;
      expectedQuantity: number;
      declaredQuantity: number;
      differenceQuantity: number;
    }>;
  }>;
}

export interface CashFundDelivery {
  id: string;
  branchId: string;
  branchName: string;
  custodyId: string;
  cashSessionId: string;
  cashRegisterId: string;
  cashRegisterName: string;
  officerUserId: string;
  officerName: string;
  cashierUserId: string;
  cashierName: string;
  currency: string;
  deliveryType: 'OPENING' | 'ADDITIONAL' | 'RETURN';
  direction: 'OFFICER_TO_CASHIER' | 'CASHIER_TO_OFFICER';
  amount: number;
  deliveryCode: string;
  status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'REJECTED' | 'CANCELLED';
  reason: string;
  registeredAt: string;
  confirmedAt?: string | null;
  rejectionReason?: string | null;
}

export interface CashFundDeliveryDetail extends CashFundDelivery {
  lines: Array<{
    denominationId: string;
    faceValue: number;
    kind: string;
    quantity: number;
    subtotal: number;
  }>;
}

export interface CashierProfile {
  isCashier: boolean;
  assignments: CashCashierAssignment[];
  /**
   * Código administrativo del cajero; null si todavía no tiene identidad.
   * Los ingresos (CJ) y egresos (EG) son series de la empresa, no del cajero.
   */
  cashierCode: string | null;
}

export interface CashierCodeChange {
  cashierUserId: string;
  cashierCode: string;
  previousCode: string;
  changed: boolean;
}

// --- Oficial de caja (asignación operativa, independiente de RBAC) --------

export interface CashOfficerAssignment {
  custodyStatus?: string | null;
  id: string;
  branchId: string;
  branchName: string;
  vaultId: string;
  currency: string;
  officerUserId: string;
  officerName: string;
  operationallyEligible?: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  assignedByUserId: string;
  assignedBy: string;
  assignedAt: string;
  disabledByUserId?: string | null;
  disabledBy?: string | null;
  disabledAt?: string | null;
  disabledReason?: string | null;
}

export interface CashOfficerProfile {
  isOfficer: boolean;
  assignments: CashOfficerAssignment[];
}

// --- Límites operativos configurables y excepciones autorizadas -----------
//
// Todos los importes viajan y se guardan como texto decimal exacto
// ("50000.00"): nunca como number. El punto flotante jamás toca un tope ni el
// monto de una excepción; solo se convierte al formatear para mostrar.

export type CashLimitScopeType =
  | 'TENANT'
  | 'BRANCH'
  | 'VAULT'
  | 'OFFICER'
  | 'CASHIER';

export type CashLimitKind = 'SINGLE' | 'DAILY' | 'CUSTODY_CASH';

/** Operaciones concretas: las únicas válidas para pedir una excepción. */
export type CashLimitOperationType =
  | 'PAYMENT'
  | 'CASH_INFLOW'
  | 'CASH_OUTFLOW'
  | 'FUND_DELIVERY'
  | 'FUND_RETURN'
  | 'VAULT_FUND'
  | 'VAULT_WITHDRAWAL'
  | 'CUSTODY_OPEN';

/** Las políticas además admiten 'ANY' (todas las operaciones). */
export type CashLimitPolicyOperationType = 'ANY' | CashLimitOperationType;

export type CashLimitExceptionStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CONSUMED'
  | 'CANCELLED';

export interface CashLimitPolicy {
  id: string;
  scopeType: CashLimitScopeType;
  branchId: string | null;
  branchName: string | null;
  vaultId: string | null;
  subjectUserId: string | null;
  subjectName: string | null;
  currency: string;
  operationType: CashLimitPolicyOperationType;
  maxSingleAmount: string | null;
  maxDailyTotal: string | null;
  maxCustodyCash: string | null;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
  previousVersionId: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  changeReason: string;
  createdByUserId: string;
  createdBy: string;
  createdAt: string;
  disabledByUserId?: string | null;
  disabledBy?: string | null;
  disabledAt?: string | null;
  disabledReason?: string | null;
}

export interface CashLimitExceptionRequest {
  id: string;
  branchId: string;
  branchName: string;
  vaultId: string | null;
  policyId: string;
  currency: string;
  operationType: CashLimitOperationType;
  limitKind: CashLimitKind;
  limitAmount: string;
  requestedAmount: string;
  differenceAmount: string;
  subjectUserId: string;
  subjectName: string;
  operationalDate: string;
  status: CashLimitExceptionStatus;
  requestReason: string;
  requestedByUserId: string;
  requestedBy: string;
  requestedAt: string;
  decidedByUserId?: string | null;
  decidedBy?: string | null;
  decidedAt?: string | null;
  decisionReason?: string | null;
  reauthenticatedAt?: string | null;
  consumedAt?: string | null;
  consumedOperationType?: string | null;
  consumedOperationId?: string | null;
}

export interface CashEffectiveLimitEntry {
  operationType: CashLimitOperationType;
  maxSingleAmount?: string;
  maxDailyTotal?: string;
  maxCustodyCash?: string;
  singlePolicyId?: string;
  dailyPolicyId?: string;
  custodyPolicyId?: string;
  dailyUsed: string;
}

export interface CashEffectiveLimits {
  branchId: string;
  currency: string;
  subjectUserId: string;
  operationalDate: string;
  limits: CashEffectiveLimitEntry[];
}

/**
 * Cuerpo `details` del error 409 CASH_LIMIT_EXCEEDED. Lo calcula y lo devuelve
 * el backend: Angular solo lo muestra y lo usa para prellenar la solicitud.
 */
export interface CashLimitExceededDetails {
  limitKind: CashLimitKind;
  policyId: string;
  operationType: CashLimitOperationType;
  currency: string;
  limitAmount: string;
  requestedAmount: string;
  differenceAmount: string;
}

// --- Transferencias formales de efectivo ---------------------------------
//
// El dinero no está disponible para quien recibe hasta que confirma monto y
// denominaciones exactos. Angular solo muestra el estado y el flujo.

export type CashTransferType =
  | 'VAULT_TO_OFFICER'
  | 'OFFICER_TO_CASHIER'
  | 'CASHIER_TO_OFFICER'
  | 'OFFICER_TO_VAULT'
  | 'VAULT_TO_VAULT'
  | 'EXTRAORDINARY';

export type CashTransferStatus =
  | 'REQUESTED'
  | 'APPROVED'
  | 'DISPATCHED'
  | 'RECEIVED'
  | 'RECONCILED'
  | 'REJECTED'
  | 'CANCELLED'
  | 'REVERSED';

export interface CashTransfer {
  historicalRecovery?: boolean;
  id: string;
  transferCode: string;
  transferType: CashTransferType;
  status: CashTransferStatus;
  sourceBranchId: string;
  sourceBranchName: string;
  destinationBranchId: string;
  destinationBranchName: string;
  sourceVaultId: string | null;
  destinationVaultId: string | null;
  senderUserId: string | null;
  senderName: string | null;
  receiverUserId: string | null;
  receiverName: string | null;
  cashRegisterId: string | null;
  cashSessionId: string | null;
  currency: string;
  amount: string;
  confirmedAmount: string | null;
  operationalDate: string;
  sequenceCode: string | null;
  reason: string;
  evidenceUrls: string[];
  isExtraordinary: boolean;
  extraordinaryReason: string | null;
  requiresApproval: boolean;
  requestedByUserId: string;
  requestedBy: string;
  requestedAt: string;
  approvedByUserId: string | null;
  approvedAt: string | null;
  approvalReason: string | null;
  dispatchedByUserId: string | null;
  dispatchedAt: string | null;
  receivedByUserId: string | null;
  receivedAt: string | null;
  reconciledByUserId: string | null;
  reconciledAt: string | null;
  rejectionReason: string | null;
  reversalOfTransferId: string | null;
  reversalReason: string | null;
}

export interface CashTransferLine {
  lineType: 'DISPATCHED' | 'CONFIRMED';
  denominationId: string;
  faceValue: string;
  currency: string;
  quantity: number;
}

export interface CashTransferDetail extends CashTransfer {
  dispatchedLines: CashTransferLine[];
  confirmedLines: CashTransferLine[];
}

// --- Arqueos sorpresa -----------------------------------------------------

export type CashAuditType = 'CASHIER' | 'OFFICER' | 'VAULT';
export type CashAuditStatus = 'OPEN' | 'DECLARED' | 'RESOLVED' | 'CANCELLED';
export type CashAuditResult = 'APPROVED' | 'OBSERVED' | 'ESCALATED';

export interface CashAudit {
  id: string;
  auditCode: string;
  auditType: CashAuditType;
  status: CashAuditStatus;
  result: CashAuditResult | null;
  branchId: string;
  branchName: string;
  vaultId: string | null;
  cashRegisterId: string | null;
  cashRegisterName: string | null;
  cashSessionId: string | null;
  custodianUserId: string | null;
  custodianName: string | null;
  currency: string;
  operationalDate: string;
  startedAt: string;
  declaredAt: string | null;
  resolvedAt: string | null;
  operationsLocked: boolean;
  expectedAmount: string | null;
  declaredAmount: string | null;
  differenceAmount: string | null;
  observations: string | null;
  evidenceUrls: string[];
  resolutionNotes: string | null;
  requestedByUserId: string;
  requestedBy: string;
  declaredByUserId: string | null;
  resolvedByUserId: string | null;
  differenceId: string | null;
}

export interface CashAuditLine {
  denominationId: string;
  faceValue: string;
  currency: string;
  expectedQuantity: number;
  declaredQuantity: number;
  differenceQuantity: number;
}

export interface CashAuditParticipant {
  userId: string;
  name: string;
  participantRole: 'SUPERVISOR' | 'CUSTODIAN' | 'WITNESS';
  acceptedAt: string | null;
  acceptanceNote: string | null;
}

/** Página de un historial de Caja: elementos y total del filtro completo. */
export interface CashListPage<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

/** Filtros de un historial de Caja; cada historial usa los que admite. */
export interface CashHistoryFilters {
  status?: string;
  type?: string;
  origin?: string;
  from?: string;
  to?: string;
}

/** Arqueo con su desglose por denominación y las firmas de sus participantes. */
export interface CashAuditView {
  audit: CashAudit;
  lines: CashAuditLine[];
  participants: CashAuditParticipant[];
}

export interface CashAuditDetail extends CashAudit {
  lines: CashAuditLine[];
  participants: CashAuditParticipant[];
}

// --- Sobrantes y faltantes ------------------------------------------------

export type CashDifferenceOrigin =
  | 'CASHIER_CLOSURE'
  | 'OFFICER_CLOSURE'
  | 'VAULT_CLOSURE'
  | 'SURPRISE_AUDIT'
  | 'CASH_TRANSFER'
  | 'DENOMINATION_COUNT';

export type CashDifferenceStatus =
  | 'PENDING_EXPLANATION'
  | 'UNDER_REVIEW'
  | 'JUSTIFIED'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'CLOSED'
  // Estados heredados de cierres anteriores al flujo formal.
  | 'PENDING'
  | 'RESOLVED'
  | 'APPROVED_EXCEPTION';

export type CashDifferenceClassification =
  | 'COUNTING_ERROR'
  | 'REGISTRATION_ERROR'
  | 'PENDING_DEPOSIT'
  | 'ROUNDING'
  | 'SYSTEM_ERROR'
  | 'CASH_LOSS'
  | 'UNDER_INVESTIGATION'
  | 'OTHER';

export interface CashDifference {
  id: string;
  origin: CashDifferenceOrigin;
  status: CashDifferenceStatus;
  differenceType: 'SHORTAGE' | 'OVERAGE';
  classification: CashDifferenceClassification | null;
  branchId: string;
  branchName: string;
  vaultId: string | null;
  cashRegisterId: string | null;
  cashSessionId: string | null;
  closureId: string | null;
  auditId: string | null;
  transferId: string | null;
  currency: string;
  method: string;
  expectedAmount: string;
  declaredAmount: string;
  amount: string;
  operationalDate: string;
  explanation: string | null;
  resolution: string | null;
  evidenceUrls: string[];
  responsibleUserId: string;
  responsibleName: string;
  reviewerUserId: string | null;
  reviewerName: string | null;
  reviewStartedAt: string | null;
  decision: string | null;
  decidedAt: string | null;
  decisionNotes: string | null;
  escalatedAt: string | null;
  closedAt: string | null;
  withinTolerance: boolean;
  requiresAdditionalApproval: boolean;
  additionalApprovedByUserId: string | null;
  additionalApprovedAt: string | null;
  tolerancePolicyId: string | null;
  compensationMovementId: string | null;
  compensationVaultMovementId: string | null;
  accountingAccountCode: string | null;
  createdAt: string;
}

export interface CashDifferenceLine {
  denominationId: string;
  faceValue: string;
  currency: string;
  expectedQuantity: number;
  declaredQuantity: number;
  differenceQuantity: number;
}

export interface CashDifferenceEvent {
  eventType: string;
  previousStatus: string | null;
  nextStatus: string | null;
  notes: string | null;
  actorUserId: string;
  actorName: string;
  createdAt: string;
}

export interface CashDifferenceDetail extends CashDifference {
  lines: CashDifferenceLine[];
  events: CashDifferenceEvent[];
}

export interface CashDifferenceTolerancePolicy {
  id: string;
  branchId: string | null;
  branchName: string | null;
  currency: string;
  origin: CashDifferenceOrigin | null;
  toleranceAmount: string;
  additionalApprovalAmount: string | null;
  recurrenceWindowDays: number;
  recurrenceAlertThreshold: number;
  shortageAccountCode: string | null;
  overageAccountCode: string | null;
  status: string;
  changeReason: string;
  createdAt: string;
}

export interface CashDifferenceReportRow {
  label: string;
  currency: string;
  incidents: number;
  shortages: number;
  overages: number;
  open: number;
  shortageAmount: string | null;
  overageAmount: string | null;
}

export interface CashDifferenceReport {
  from: string;
  to: string;
  groupBy: 'BRANCH' | 'USER' | 'ORIGIN' | 'TYPE';
  rows: CashDifferenceReportRow[];
}

export interface CashTransferReceipt {
  accepted: boolean;
  code?: string;
  message?: string;
  dispatchedAmount?: string;
  confirmedAmount?: string;
  difference?: CashDifference | null;
  transfer: CashTransfer;
}


/**
 * El día de la bóveda, tal como lo devuelve el backend.
 *
 * `denominations` es el catálogo a contar —qué billetes existen en esa
 * bóveda—, sin las cantidades: quien cuenta no puede ver lo que se espera de
 * él, o el conteo a ciegas deja de serlo.
 */
export interface CashVaultDayDetail {
  vaultId: string;
  branchId: string;
  currency: string;
  balance: number;
  denominations: Array<{
    denominationId: string;
    faceValue: number;
    kind: 'BILL' | 'COIN';
  }>;
  currentDay: {
    id: string;
    businessDate: string;
    status: 'OPEN' | 'CLOSING' | 'CLOSED';
    openingExpected: number;
    openingDeclared: number;
    openingDifference: number;
    openedAt: string;
  } | null;
  lastClosedDay: {
    id: string;
    businessDate: string;
    closingDeclared: number;
    closingDifference: number;
    closedAt: string;
  } | null;
}

export interface CashVaultDayRequest {
  branchId: string;
  currency: string;
  lines: Array<{ denominationId: string; declaredQuantity: number }>;
  notes: string;
  idempotencyKey: string;
}

export interface CashVaultDayResult {
  id: string;
  businessDate: string;
  status: string;
  balanced: boolean;
  difference: CashDifference | null;
}
