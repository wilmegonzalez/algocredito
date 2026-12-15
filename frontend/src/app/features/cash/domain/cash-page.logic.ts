import { CASH_MOVEMENT_LABELS } from '../../../shared/utils/cash-movement-labels';
import { formatMoney } from '../../../shared/utils/currency';
import { REASON_MIN_LENGTH } from '../../../shared/utils/reason';
import type {
  CashLimitExceededDetails,
  CashLimitExceptionStatus,
  CashLimitKind,
  CashLimitOperationType,
  CashLimitPolicyOperationType,
  CashLimitScopeType,
  CashRegister,
  CashSessionDetail,
  CashSessionStatus,
  CashTransferType,
  CashTransferStatus,
  CashAuditType,
  CashAuditStatus,
  CashAuditResult
} from '../models/cash.models';
import type {
  CashActionKind,
  CashCashierAssignForm,
  CashCashierCodeForm,
  CashDeclarationLineForm,
  CashLimitExceptionDecisionForm,
  CashLimitExceptionRequestForm,
  CashLimitPolicyForm,
  CashMovementForm,
  CashOfficerAssignForm,
  CashOpeningForm,
  CashRegisterForm,
  CashSettingsForm,
  CashTransferRequestForm,
  CashAuditRequestForm,
  CashAuditResolutionForm
} from './cash-page.types';

export const CASH_SESSION_STATUSES = [
  'OPEN',
  'REOPENED',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
  'CLOSED',
  'CANCELLED'
] as const satisfies readonly CashSessionStatus[];

export const CASH_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING_FUNDING: 'Pendiente de fondeo',
  OPEN: 'Abierta',
  SUBMITTED: 'Enviada',
  UNDER_REVIEW: 'En revisión',
  APPROVED: 'Aprobada',
  CLOSED_DIRECT: 'Cerrado directamente por el propietario',
  REJECTED: 'Rechazada',
  REOPENED: 'Reabierta',
  CLOSED: 'Cerrada',
  CANCELLED: 'Cancelada',
  SUPERSEDED: 'Sustituida'
};

export const CASH_PAYMENT_METHOD_LABELS: Readonly<Record<string, string>> = {
  CASH: 'Efectivo',
  TRANSFER: 'Transferencia',
  BANK_DEPOSIT: 'Depósito bancario',
  CARD: 'Tarjeta',
  CHECK: 'Cheque',
  DIRECT_DEBIT: 'Débito automático',
  DIGITAL: 'Pago digital',
  OTHER: 'Otro'
};

// En `shared` porque también las usa la supervisión de funciones (Seguridad), que no puede depender de Caja.
export { CASH_MOVEMENT_LABELS } from '../../../shared/utils/cash-movement-labels';

export const CASH_EVIDENCE_PURPOSE_LABELS: Readonly<Record<string, string>> = {
  PAYMENT: 'Evidencia del pago',
  CLOSURE: 'Evidencia del cierre',
  MOVEMENT: 'Evidencia del movimiento',
  DIFFERENCE: 'Evidencia de diferencia',
  DEPOSIT: 'Comprobante de depósito',
  OTHER: 'Otra evidencia'
};

export const CASH_ACTION_TITLES: Readonly<Record<CashActionKind, string>> = {
  REVIEW: 'Iniciar revisión',
  APPROVE: 'Aprobar cierre',
  REJECT: 'Rechazar cierre',
  CLOSE: 'Cerrar definitivamente',
  REOPEN: 'Reabrir jornada',
  REVERSE_MOVEMENT: 'Revertir movimiento'
};

type CashDetailContext = {
  session: Pick<CashSessionDetail['session'], 'status' | 'responsibleUserId'>;
};

export function createCashOpeningForm(
  branchId = '',
  responsibleUserId = ''
): CashOpeningForm {
  return { branchId, openingAmount: 0, responsibleUserId };
}

export function createCashCashierAssignForm(
  branchId = ''
): CashCashierAssignForm {
  return {
    branchId,
    cashRegisterId: '',
    cashierUserId: '',
    reason: '',
    effectiveFrom: '',
    effectiveUntil: ''
  };
}

export function createCashCashierCodeForm(
  cashierUserId = '',
  code = ''
): CashCashierCodeForm {
  return { cashierUserId, code, reason: '' };
}

export function createCashOfficerAssignForm(
  branchId = '',
  currency = ''
): CashOfficerAssignForm {
  return {
    branchId,
    currency,
    officerUserId: '',
    reason: '',
    effectiveFrom: '',
    effectiveUntil: ''
  };
}

export function createCashRegisterForm(
  branchId = '',
  currency = 'DOP'
): CashRegisterForm {
  return {
    branchId,
    code: '',
    name: '',
    registerType: 'PHYSICAL',
    currency,
    isDefault: false,
    registerId: '',
    reason: ''
  };
}

/**
 * Formulario de edición a partir de una caja existente.
 *
 * La sucursal viaja como dato, no como campo editable: mover una caja de
 * sucursal dejaría sus jornadas, entregas y cuadres colgando de un sitio
 * donde nunca ocurrieron. Para eso se crea otra caja y se archiva ésta.
 */
export function editCashRegisterForm(register: {
  id: string;
  branchId: string;
  code: string;
  name: string;
  registerType: 'PHYSICAL' | 'VIRTUAL';
  currency: string;
  isDefault: boolean;
}): CashRegisterForm {
  return {
    branchId: register.branchId,
    code: register.code,
    name: register.name,
    registerType: register.registerType,
    currency: register.currency,
    isDefault: register.isDefault,
    registerId: register.id,
    reason: ''
  };
}

/** Si el formulario cumple lo que el backend exige antes de enviarlo. */
export function cashRegisterFormReady(form: CashRegisterForm): boolean {
  const base = form.branchId.trim().length > 0
    && form.code.trim().length >= 2
    && form.name.trim().length >= 2
    && /^[A-Za-z]{3}$/.test(form.currency.trim());
  // Al editar, el motivo queda registrado en la auditoría: sin él no se
  // puede reconstruir por qué cambió una caja.
  return form.registerId
    ? base && (form.reason ?? '').trim().length >= REASON_MIN_LENGTH
    : base;
}

export function createCashMovementForm(): CashMovementForm {
  return {
    movementType: 'ADDITIONAL_FUND',
    direction: 'INFLOW',
    category: '',
    amount: null,
    reason: '',
    evidenceUrls: [],
    denominationLines: []
  };
}

export function createCashSettingsForm(
  settings?: CashSettingsForm
): CashSettingsForm {
  if (settings) {
    return {
      requireSessionForNonPrivileged:
        settings.requireSessionForNonPrivileged,
      requireReview: settings.requireReview,
      latePaymentPolicy: settings.latePaymentPolicy
    };
  }
  return {
    requireSessionForNonPrivileged: true,
    requireReview: true,
    latePaymentPolicy: 'REVIEW_REQUIRED'
  };
}

export function createCashDeclarationLines(
  summary: CashSessionDetail['summary']
): CashDeclarationLineForm[] {
  return summary.map((line) => ({
    method: line.code,
    declaredAmount: line.expectedAmount,
    reference: '',
    evidenceUrls: [],
    requiresReference: line.requiresReference,
    requiresEvidence: line.requiresEvidence,
    uploading: false,
    denominationLines: []
  }));
}

export function isCashOwner(tenantOwner: boolean | null | undefined): boolean {
  return tenantOwner === true;
}

export function isOwnerResponsibleForCashDetail(
  detail: CashDetailContext | null,
  tenantOwner: boolean | null | undefined,
  userId: string | null | undefined
): boolean {
  return Boolean(
    detail
    && isCashOwner(tenantOwner)
    && detail.session.responsibleUserId === userId
  );
}

/**
 * Mueve efectivo quien responde por la caja; otra persona solo corrige con un
 * ajuste formal, si tiene ese permiso. El backend decide: esto evita ofrecer una
 * acción que va a rechazar.
 */
/**
 * Ajuste formal (C-07 / F2): exige el permiso y no se hace sobre la propia caja, salvo el propietario, que cierra su
 * jornada sin revisión. El backend lo exige igual; aquí solo se evita ofrecerlo.
 */
export function canFormalAdjust(hasPermission: boolean, isResponsible: boolean, isOwner: boolean): boolean {
  return hasPermission && (!isResponsible || isOwner);
}

export function canAddCashMovement(
  detail: CashDetailContext | null,
  hasPermission: boolean,
  isResponsible: boolean,
  canAdjust: boolean
): boolean {
  return Boolean(
    detail
    && ['OPEN', 'REOPENED'].includes(detail.session.status)
    && hasPermission
    && (isResponsible || canAdjust)
  );
}

export function activeCashRegisters(
  registers: readonly CashRegister[]
): CashRegister[] {
  return registers.filter((register) => register.status === 'ACTIVE');
}

export function canSubmitCashDetail(
  detail: CashDetailContext | null,
  tenantOwner: boolean | null | undefined,
  userId: string | null | undefined,
  hasPermission: boolean
): boolean {
  return Boolean(
    detail
    && ['OPEN', 'REOPENED'].includes(detail.session.status)
    && (
      isCashOwner(tenantOwner)
      || detail.session.responsibleUserId === userId
    )
    && hasPermission
  );
}

export function canReviewCashDetail(
  detail: CashDetailContext | null,
  tenantOwner: boolean | null | undefined,
  userId: string | null | undefined,
  hasPermission: boolean
): boolean {
  return Boolean(
    detail?.session.status === 'SUBMITTED'
    && !isOwnerResponsibleForCashDetail(detail, tenantOwner, userId)
    && hasPermission
  );
}

export function canApproveCashDetail(
  detail: CashDetailContext | null,
  tenantOwner: boolean | null | undefined,
  userId: string | null | undefined,
  hasPermission: boolean
): boolean {
  return Boolean(
    detail
    && ['SUBMITTED', 'UNDER_REVIEW'].includes(detail.session.status)
    && !isOwnerResponsibleForCashDetail(detail, tenantOwner, userId)
    && hasPermission
  );
}

export function canCloseCashDetail(
  detail: CashDetailContext | null,
  tenantOwner: boolean | null | undefined,
  userId: string | null | undefined,
  hasPermission: boolean
): boolean {
  const ownerResponsible = isOwnerResponsibleForCashDetail(
    detail,
    tenantOwner,
    userId
  );
  return Boolean(
    detail
    && (
      detail.session.status === 'APPROVED'
      || (
        ownerResponsible
        && ['SUBMITTED', 'UNDER_REVIEW'].includes(detail.session.status)
      )
    )
    && hasPermission
  );
}

export function canReopenCashDetail(
  detail: CashDetailContext | null,
  hasPermission: boolean
): boolean {
  return Boolean(
    detail
    && ['SUBMITTED', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'CLOSED']
      .includes(detail.session.status)
    && hasPermission
  );
}

export function cashActionTitle(
  action: CashActionKind | null,
  ownerResponsible: boolean
): string {
  if (!action) return '';
  if (action === 'CLOSE' && ownerResponsible) {
    return 'Cerrar jornada directamente';
  }
  return CASH_ACTION_TITLES[action];
}

export function latestCashDifference(
  detail: { closures: ReadonlyArray<{ differenceTotal: number }> } | null
): number {
  return detail?.closures[0]?.differenceTotal ?? 0;
}

export function cashDeclarationUploading(
  lines: readonly CashDeclarationLineForm[]
): boolean {
  return lines.some((line) => line.uploading);
}

export function missingCashDeclarationEvidence(
  lines: readonly CashDeclarationLineForm[]
): CashDeclarationLineForm | undefined {
  return lines.find(
    (line) => line.requiresEvidence
      && Number(line.declaredAmount) > 0
      && line.evidenceUrls.length === 0
  );
}

export function cashStatusLabel(status: string): string {
  return CASH_STATUS_LABELS[status] ?? status;
}

export function cashPaymentMethodLabel(method: string): string {
  return CASH_PAYMENT_METHOD_LABELS[method] ?? method;
}

export function cashMovementLabel(type: string): string {
  return CASH_MOVEMENT_LABELS[type] ?? type;
}

export function cashEvidencePurposeLabel(purpose: string): string {
  return CASH_EVIDENCE_PURPOSE_LABELS[purpose] ?? 'Evidencia';
}

export function cashMoney(value: number | string, currency: string): string {
  return formatMoney(Number(value), currency);
}

// --- Límites operativos configurables y excepciones autorizadas ----------

export const CASH_LIMIT_SCOPE_LABELS:
  Readonly<Record<CashLimitScopeType, string>> = {
    TENANT: 'Empresa',
    BRANCH: 'Sucursal',
    VAULT: 'Bóveda',
    OFFICER: 'Oficial de caja',
    CASHIER: 'Cajero'
  };

export const CASH_LIMIT_OPERATION_LABELS:
  Readonly<Record<CashLimitPolicyOperationType, string>> = {
    ANY: 'Todas',
    PAYMENT: 'Cobro en efectivo',
    CASH_INFLOW: 'Entrada de caja',
    CASH_OUTFLOW: 'Salida de caja',
    FUND_DELIVERY: 'Entrega de fondo',
    FUND_RETURN: 'Devolución de fondo',
    VAULT_FUND: 'Fondeo de bóveda',
    VAULT_WITHDRAWAL: 'Retiro de bóveda',
    CUSTODY_OPEN: 'Apertura de custodia'
  };

export const CASH_LIMIT_KIND_LABELS: Readonly<Record<CashLimitKind, string>> = {
  SINGLE: 'Por operación',
  DAILY: 'Total diario',
  CUSTODY_CASH: 'Efectivo máximo bajo custodia'
};

export const CASH_LIMIT_EXCEPTION_STATUS_LABELS:
  Readonly<Record<CashLimitExceptionStatus, string>> = {
    PENDING: 'Pendiente de aprobación',
    APPROVED: 'Aprobada',
    REJECTED: 'Rechazada',
    CONSUMED: 'Utilizada',
    CANCELLED: 'Cancelada'
  };

export const CASH_LIMIT_SCOPES = [
  'TENANT', 'BRANCH', 'VAULT', 'OFFICER', 'CASHIER'
] as const satisfies readonly CashLimitScopeType[];

export const CASH_LIMIT_POLICY_OPERATIONS = [
  'ANY', 'PAYMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'FUND_DELIVERY',
  'FUND_RETURN', 'VAULT_FUND', 'VAULT_WITHDRAWAL', 'CUSTODY_OPEN'
] as const satisfies readonly CashLimitPolicyOperationType[];

/** Texto decimal exacto con hasta dos decimales, igual que el backend. */
export const CASH_LIMIT_AMOUNT_PATTERN = '\\d{1,9}([.,]\\d{1,2})?';

export function cashLimitScopeLabel(scope: string): string {
  return CASH_LIMIT_SCOPE_LABELS[scope as CashLimitScopeType] ?? scope;
}

export function cashLimitOperationLabel(operation: string): string {
  return CASH_LIMIT_OPERATION_LABELS[
    operation as CashLimitPolicyOperationType
  ] ?? operation;
}

export function cashLimitKindLabel(kind: string): string {
  return CASH_LIMIT_KIND_LABELS[kind as CashLimitKind] ?? kind;
}

export function cashLimitExceptionStatusLabel(status: string): string {
  return CASH_LIMIT_EXCEPTION_STATUS_LABELS[
    status as CashLimitExceptionStatus
  ] ?? status;
}

/**
 * Formatea un importe que viaja como texto decimal exacto. La conversión a
 * number ocurre únicamente aquí, para presentar: el valor original nunca se
 * modifica ni se reenvía convertido.
 */
export function cashLimitMoney(
  value: string | null | undefined,
  currency: string
): string {
  if (value === null || value === undefined || value === '') return '—';
  return formatMoney(Number(value), currency, 2);
}

export function cashLimitScopeNeedsBranch(scope: CashLimitScopeType): boolean {
  return scope === 'BRANCH' || scope === 'VAULT';
}

export function cashLimitScopeNeedsVault(scope: CashLimitScopeType): boolean {
  return scope === 'VAULT';
}

export function cashLimitScopeNeedsSubject(scope: CashLimitScopeType): boolean {
  return scope === 'OFFICER' || scope === 'CASHIER';
}

export function createCashLimitPolicyForm(
  branchId = '',
  currency = 'DOP'
): CashLimitPolicyForm {
  return {
    scopeType: 'BRANCH',
    branchId,
    vaultId: '',
    subjectUserId: '',
    currency,
    operationType: 'ANY',
    maxSingleAmount: '',
    maxDailyTotal: '',
    maxCustodyCash: '',
    effectiveFrom: '',
    effectiveUntil: '',
    changeReason: ''
  };
}

export function createCashLimitExceptionDecisionForm(
  decision: 'APPROVED' | 'REJECTED' = 'APPROVED'
): CashLimitExceptionDecisionForm {
  return { decision, reason: '', password: '', totpCode: '' };
}

function normalizedLimitAmount(value: string): string {
  return value.trim().replace(',', '.');
}

export function isCashLimitAmount(value: string): boolean {
  return /^\d{1,9}(\.\d{1,2})?$/.test(normalizedLimitAmount(value));
}

/**
 * Réplica exacta de las reglas de forma que ya aplican el esquema del backend
 * y un CHECK de PostgreSQL. Angular solo evita enviar algo que sabemos
 * inválido: la validación que decide sigue siendo la del servidor.
 */
export function cashLimitPolicyFormError(form: CashLimitPolicyForm): string {
  const scope = form.scopeType;
  if (cashLimitScopeNeedsBranch(scope) && !form.branchId) {
    return 'Selecciona la sucursal a la que aplica este alcance.';
  }
  if (!cashLimitScopeNeedsBranch(scope) && form.branchId) {
    return 'Este alcance no admite una sucursal específica.';
  }
  if (cashLimitScopeNeedsVault(scope) && !form.vaultId) {
    return 'Selecciona la bóveda a la que aplica este alcance.';
  }
  if (!cashLimitScopeNeedsVault(scope) && form.vaultId) {
    return 'Este alcance no admite una bóveda específica.';
  }
  if (cashLimitScopeNeedsSubject(scope) && !form.subjectUserId) {
    return 'Selecciona la persona a la que aplica este alcance.';
  }
  if (!cashLimitScopeNeedsSubject(scope) && form.subjectUserId) {
    return 'Este alcance no admite una persona específica.';
  }
  if (!/^[A-Za-z]{3}$/.test(form.currency.trim())) {
    return 'Indica la moneda con un código de tres letras.';
  }
  const amounts = [form.maxSingleAmount, form.maxDailyTotal, form.maxCustodyCash];
  if (!amounts.some((amount) => amount.trim())) {
    return 'Configura al menos un tope: por operación, total diario o efectivo bajo custodia.';
  }
  const invalid = amounts.find(
    (amount) => amount.trim() && !isCashLimitAmount(amount)
  );
  if (invalid !== undefined) {
    return 'Indica montos válidos con hasta dos decimales.';
  }
  if (form.maxCustodyCash.trim() && scope === 'CASHIER') {
    return 'El efectivo máximo bajo custodia no aplica al alcance Cajero.';
  }
  if (
    form.effectiveFrom && form.effectiveUntil
    && form.effectiveUntil < form.effectiveFrom
  ) {
    return 'La vigencia hasta no puede ser anterior a la vigencia desde.';
  }
  if (form.changeReason.trim().length < REASON_MIN_LENGTH) {
    return `Explica el motivo del cambio con al menos ${REASON_MIN_LENGTH} caracteres.`;
  }
  return '';
}

/**
 * Cuerpo listo para POST /cash/limits/policies. Los topes se envían como el
 * texto decimal capturado, sin pasar por number en ningún momento.
 */
export function cashLimitPolicyPayload(
  form: CashLimitPolicyForm
): Record<string, unknown> {
  const amount = (value: string): string | undefined => (
    value.trim() ? normalizedLimitAmount(value) : undefined
  );
  return {
    scopeType: form.scopeType,
    branchId: form.branchId || undefined,
    vaultId: form.vaultId || undefined,
    subjectUserId: form.subjectUserId || undefined,
    currency: form.currency.trim().toUpperCase(),
    operationType: form.operationType,
    maxSingleAmount: amount(form.maxSingleAmount),
    maxDailyTotal: amount(form.maxDailyTotal),
    maxCustodyCash: amount(form.maxCustodyCash),
    effectiveFrom: form.effectiveFrom || undefined,
    effectiveUntil: form.effectiveUntil || undefined,
    changeReason: form.changeReason.trim()
  };
}

function limitRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function limitText(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === 'string' ? value : '';
}

/**
 * Lee el `details` del 409 CASH_LIMIT_EXCEEDED que devuelve el backend cuando
 * una operación supera un tope. Devuelve null para cualquier otro error: la
 * decisión de si el límite se excedió nunca se calcula en Angular.
 */
export function cashLimitExceededDetails(
  error: unknown
): CashLimitExceededDetails | null {
  const body = limitRecord(limitRecord(error)?.['error']);
  if (!body || body['code'] !== 'CASH_LIMIT_EXCEEDED') return null;
  const details = limitRecord(body['details']);
  if (!details) return null;
  const limitKind = limitText(details, 'limitKind');
  const operationType = limitText(details, 'operationType');
  if (!limitKind || !operationType) return null;
  return {
    limitKind: limitKind as CashLimitKind,
    policyId: limitText(details, 'policyId'),
    operationType: operationType as CashLimitOperationType,
    currency: limitText(details, 'currency'),
    limitAmount: limitText(details, 'limitAmount'),
    requestedAmount: limitText(details, 'requestedAmount'),
    differenceAmount: limitText(details, 'differenceAmount')
  };
}

export function isCashLimitSelfApprovalError(error: unknown): boolean {
  const body = limitRecord(limitRecord(error)?.['error']);
  return body?.['code'] === 'CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED';
}

export function createCashLimitExceptionRequestForm(
  branchId: string,
  details: CashLimitExceededDetails,
  vaultId = ''
): CashLimitExceptionRequestForm {
  return {
    branchId,
    vaultId,
    currency: details.currency,
    operationType: details.operationType,
    limitKind: details.limitKind,
    limitAmount: details.limitAmount,
    requestedAmount: details.requestedAmount,
    differenceAmount: details.differenceAmount,
    reason: ''
  };
}

export const CASH_TRANSFER_TYPE_LABELS:
  Readonly<Record<CashTransferType, string>> = {
    VAULT_TO_OFFICER: 'Bóveda a oficial de caja',
    OFFICER_TO_CASHIER: 'Oficial de caja a cajero',
    CASHIER_TO_OFFICER: 'Cajero a oficial de caja',
    OFFICER_TO_VAULT: 'Oficial de caja a bóveda',
    VAULT_TO_VAULT: 'Bóveda a bóveda de otra sucursal',
    EXTRAORDINARY: 'Extraordinaria autorizada'
  };

export const CASH_TRANSFER_STATUS_LABELS:
  Readonly<Record<CashTransferStatus, string>> = {
    REQUESTED: 'Solicitada',
    APPROVED: 'Aprobada',
    DISPATCHED: 'Despachada, en tránsito',
    RECEIVED: 'Recibida y confirmada',
    RECONCILED: 'Conciliada',
    REJECTED: 'Rechazada',
    CANCELLED: 'Cancelada',
    REVERSED: 'Reversada'
  };

export const CASH_TRANSFER_TYPES = [
  'VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER',
  'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
] as const satisfies readonly CashTransferType[];

export function cashTransferTypeLabel(type: string): string {
  return CASH_TRANSFER_TYPE_LABELS[type as CashTransferType] ?? type;
}

export function cashTransferStatusLabel(status: string): string {
  return CASH_TRANSFER_STATUS_LABELS[status as CashTransferStatus] ?? status;
}

/**
 * El dinero solo está disponible para quien recibe a partir de la
 * confirmación. Mientras está despachada sigue en tránsito.
 */
export function cashTransferInTransit(status: string): boolean {
  return status === 'DISPATCHED';
}

export function cashTransferNeedsApproval(transfer: {
  status: string;
  requiresApproval: boolean;
}): boolean {
  return transfer.requiresApproval && transfer.status === 'REQUESTED';
}

export function cashTransferCanDispatch(transfer: {
  status: string;
  requiresApproval: boolean;
}): boolean {
  return transfer.requiresApproval
    ? transfer.status === 'APPROVED'
    : ['REQUESTED', 'APPROVED'].includes(transfer.status);
}

export function createCashTransferRequestForm(
  sourceBranchId = ''
): CashTransferRequestForm {
  return {
    transferType: 'VAULT_TO_OFFICER',
    sourceBranchId,
    destinationBranchId: sourceBranchId,
    senderUserId: '',
    receiverUserId: '',
    cashRegisterId: '',
    amount: 0,
    reason: '',
    isExtraordinary: false,
    extraordinaryReason: ''
  };
}

export const CASH_AUDIT_TYPE_LABELS: Readonly<Record<CashAuditType, string>> = {
  CASHIER: 'Cajero',
  OFFICER: 'Oficial de caja',
  VAULT: 'Bóveda'
};

export const CASH_AUDIT_STATUS_LABELS:
  Readonly<Record<CashAuditStatus, string>> = {
    OPEN: 'En conteo, caja bloqueada',
    DECLARED: 'Conteo declarado',
    RESOLVED: 'Resuelto',
    CANCELLED: 'Cancelado'
  };

export const CASH_AUDIT_RESULT_LABELS:
  Readonly<Record<CashAuditResult, string>> = {
    APPROVED: 'Aprobado',
    OBSERVED: 'Observado',
    ESCALATED: 'Escalado'
  };

export const CASH_AUDIT_TYPES = [
  'CASHIER', 'OFFICER', 'VAULT'
] as const satisfies readonly CashAuditType[];

export function cashAuditTypeLabel(type: string): string {
  return CASH_AUDIT_TYPE_LABELS[type as CashAuditType] ?? type;
}

export function cashAuditStatusLabel(status: string): string {
  return CASH_AUDIT_STATUS_LABELS[status as CashAuditStatus] ?? status;
}

export function cashAuditResultLabel(result: string | null): string {
  return result ? (CASH_AUDIT_RESULT_LABELS[result as CashAuditResult] ?? result) : '—';
}

/** Mientras el arqueo esté abierto o declarado, la caja sigue bloqueada. */
export function cashAuditLocksOperations(audit: {
  status: string;
  operationsLocked: boolean;
}): boolean {
  return audit.operationsLocked && ['OPEN', 'DECLARED'].includes(audit.status);
}

export function createCashAuditRequestForm(branchId = ''): CashAuditRequestForm {
  return {
    auditType: 'CASHIER',
    branchId,
    cashRegisterId: '',
    custodianUserId: '',
    password: '',
    totpCode: ''
  };
}

export function createCashAuditResolutionForm(): CashAuditResolutionForm {
  return {
    result: 'APPROVED',
    resolutionNotes: '',
    password: '',
    totpCode: ''
  };
}

// --- Sobrantes y faltantes ------------------------------------------------

const CASH_DIFFERENCE_ORIGIN_LABELS: Record<string, string> = {
  CASHIER_CLOSURE: 'Cuadre del cajero',
  OFFICER_CLOSURE: 'Cuadre del oficial',
  VAULT_CLOSURE: 'Cierre de bóveda',
  SURPRISE_AUDIT: 'Arqueo sorpresa',
  CASH_TRANSFER: 'Transferencia de efectivo',
  DENOMINATION_COUNT: 'Conteo de denominaciones'
};

const CASH_DIFFERENCE_STATUS_LABELS: Record<string, string> = {
  PENDING_EXPLANATION: 'Pendiente de explicación',
  UNDER_REVIEW: 'En revisión',
  JUSTIFIED: 'Justificada',
  APPROVED: 'Aprobada',
  REJECTED: 'Rechazada',
  ESCALATED: 'Escalada',
  CLOSED: 'Cerrada',
  PENDING: 'Pendiente de explicación',
  RESOLVED: 'Cerrada',
  APPROVED_EXCEPTION: 'Aprobada como excepción'
};

const CASH_DIFFERENCE_CLASSIFICATION_LABELS: Record<string, string> = {
  COUNTING_ERROR: 'Error de conteo',
  REGISTRATION_ERROR: 'Error de registro',
  PENDING_DEPOSIT: 'Depósito pendiente',
  ROUNDING: 'Redondeo',
  SYSTEM_ERROR: 'Error del sistema',
  CASH_LOSS: 'Pérdida de efectivo',
  UNDER_INVESTIGATION: 'En investigación',
  OTHER: 'Otro'
};

export function cashDifferenceOriginLabel(origin: string): string {
  return CASH_DIFFERENCE_ORIGIN_LABELS[origin] ?? origin;
}

export function cashDifferenceStatusLabel(status: string): string {
  return CASH_DIFFERENCE_STATUS_LABELS[status] ?? status;
}

export function cashDifferenceClassificationLabel(
  classification: string | null
): string {
  return classification
    ? (CASH_DIFFERENCE_CLASSIFICATION_LABELS[classification] ?? classification)
    : '—';
}

/**
 * Un expediente sigue abierto mientras no llegue a cerrado. Los estados
 * heredados de cierres anteriores al flujo formal cuentan como cerrados.
 */
export function cashDifferenceIsOpen(status: string): boolean {
  return !['CLOSED', 'RESOLVED', 'APPROVED_EXCEPTION'].includes(status);
}

/**
 * Motivo escrito por quien administra, ya recortado.
 *
 * Cancelar el diálogo del navegador devuelve `null`; se trata como cadena
 * vacía para poder distinguir «no escribió nada» de «escribió algo corto».
 */
export function normalizeRegisterReason(value: string | null): string {
  return (value ?? '').trim();
}


/**
 * Cajas activas de una sucursal, para elegir ventanilla.
 *
 * Se descartan las inactivas y archivadas: sentar a un cajero en una caja
 * retirada de la operación produciría una jornada que nadie puede cuadrar.
 */
export function assignableRegisters<T extends {
  branchId: string;
  status: string;
  hasActiveCashierAssignment: boolean;
  isDefault: boolean;
  name: string;
}>(registers: readonly T[], branchId: string): T[] {
  if (!branchId) return [];
  return registers
    .filter((register) => register.branchId === branchId)
    .filter((register) => register.status === 'ACTIVE')
    .filter((register) => !register.hasActiveCashierAssignment)
    // La predeterminada primero: es la respuesta correcta casi siempre.
    .sort((left, right) => {
      if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
      return left.name.localeCompare(right.name, 'es');
    });
}

/**
 * Si hace falta preguntar por la caja.
 *
 * Con una sola ventanilla la pregunta sobra y solo añade un campo más a un
 * formulario que ya pide sucursal, persona y motivo.
 */
export function needsRegisterChoice<T extends {
  branchId: string;
  status: string;
  hasActiveCashierAssignment: boolean;
  isDefault: boolean;
  name: string;
}>(registers: readonly T[], branchId: string): boolean {
  return assignableRegisters(registers, branchId).length > 1;
}
