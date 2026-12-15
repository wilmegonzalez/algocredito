import { roundMoney } from '../../../shared/format/number-format';
import type {
  CashDenomination,
  CashAuditType,
  CashTransferType,
  CashLimitKind,
  CashLimitOperationType,
  CashLimitPolicyOperationType,
  CashLimitScopeType,
  CashPaymentMethod
} from '../models/cash.models';

export type CashActionKind =
  | 'REVIEW'
  | 'APPROVE'
  | 'REJECT'
  | 'CLOSE'
  | 'REOPEN'
  | 'REVERSE_MOVEMENT';

export interface CashOpeningForm {
  /**
   * La jornada se abre en una sucursal. La caja la resuelve el backend: esta
   * pantalla nunca elige "Caja-1".
   */
  branchId: string;
  openingAmount: number;
  responsibleUserId: string;
}

export interface CashCashierAssignForm {
  /**
   * Sucursal donde el cajero atiende. Basta con esto: si la sucursal tiene
   * una sola caja, el backend la resuelve.
   */
  branchId: string;
  /**
   * Caja concreta, cuando la sucursal tiene más de una ventanilla.
   *
   * Vacío significa «la principal de la sucursal». Una empresa de una sola
   * caja nunca ve este campo; una con tres ventanillas necesita decir en
   * cuál se sienta cada cajero.
   */
  cashRegisterId: string;
  cashierUserId: string;
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string;
}

/** Cambio del código administrativo del cajero (identifica a la persona). */
export interface CashCashierCodeForm {
  cashierUserId: string;
  code: string;
  reason: string;
}

export interface CashCashierStatusForm {
  assignmentId: string;
  action: 'DISABLE';
  reason: string;
}

export interface CashOfficerAssignForm {
  branchId: string;
  currency: string;
  officerUserId: string;
  reason: string;
  effectiveFrom: string;
  effectiveUntil: string;
}

export interface CashRegisterForm {
  branchId: string;
  code: string;
  name: string;
  registerType: 'PHYSICAL' | 'VIRTUAL';
  currency: string;
  isDefault: boolean;
  /**
   * Caja que se está editando. Vacío al crear una nueva.
   *
   * La sucursal no se edita: mover una caja de sucursal dejaría sus
   * jornadas, entregas y cuadres históricos colgando de un sitio donde
   * nunca ocurrieron.
   */
  registerId?: string;
  /** Motivo del cambio. El backend lo exige al modificar, no al crear. */
  reason?: string;
}

export interface CashMovementForm {
  movementType:
    | 'ADDITIONAL_FUND'
    | 'WITHDRAWAL'
    | 'AUTHORIZED_EXPENSE'
    | 'DEPOSIT'
    | 'FORMAL_ADJUSTMENT'
    | 'OTHER';
  direction: 'INFLOW' | 'OUTFLOW';
  category: string;
  amount: number | null;
  reason: string;
  expenseId?: string;
  bankAccountId?: string;
  evidenceUrls: string[];
  denominationLines: CashDenominationEntry[];
  /** Excepción ya autorizada que permite exceder el límite configurado. */
  limitExceptionId?: string;
}

export interface CashSettingsForm {
  requireSessionForNonPrivileged: boolean;
  requireReview: boolean;
  latePaymentPolicy: string;
}

export type CashPaymentMethodForm = CashPaymentMethod;

export interface CashDeclarationLineForm {
  method: string;
  declaredAmount: number;
  reference: string;
  evidenceUrls: string[];
  requiresReference: boolean;
  requiresEvidence: boolean;
  uploading: boolean;
  denominationLines: CashDenominationEntry[];
}

/** Fila editable de denominación: cantidad capturada por el usuario más los
 * datos de referencia (valor facial, tipo) para mostrarla sin recargar. */
export interface CashDenominationEntry {
  denominationId: string;
  faceValue: number;
  kind: 'BILL' | 'COIN';
  quantity: number;
}

export interface CashCustodyOpenForm {
  branchId: string;
  currency: string;
  /**
   * Billetes que el oficial se lleva.
   *
   * El porcentaje de la política es el máximo que puede sacar, no una cifra
   * que tenga que componer: el 60 % de una bóveda con RD$ 1,000,001 son
   * RD$ 600,000.60 y no hay forma de llevarse sesenta centavos.
   */
  denominationLines: CashDenominationEntry[];
  /** Excepción ya autorizada que permite exceder el límite configurado. */
  limitExceptionId?: string;
}

export interface CashCustodyPolicyForm {
  officerAllocationPercent: number;
  reason: string;
}

/**
 * Conteo de apertura o cierre del día de la bóveda.
 *
 * Solo cantidades contadas. La esperada no viaja en ningún sentido: no se
 * recibe del servidor para no dictarle el resultado a quien cuenta, ni se le
 * envía, porque es él quien la calcula.
 */
export interface CashVaultDayForm {
  branchId: string;
  currency: string;
  lines: Array<{
    denominationId: string;
    faceValue: number;
    kind: 'BILL' | 'COIN';
    declaredQuantity: number;
  }>;
  notes: string;
}

export interface CashVaultFundForm {
  branchId: string;
  currency: string;
  amount: number;
  reason: string;
  /** Billetes que entran o salen. Su suma tiene que dar el monto. */
  denominationLines: CashDenominationEntry[];
  /** Excepción ya autorizada que permite exceder el límite configurado. */
  limitExceptionId?: string;
}

export interface CashDeliveryForm {
  cashierUserId: string;
  cashRegisterId: string;
  branchId: string;
  deliveryType: 'OPENING' | 'ADDITIONAL';
  amount: number;
  reason: string;
  denominationLines: CashDenominationEntry[];
  /** Excepción ya autorizada que permite exceder el límite configurado. */
  limitExceptionId?: string;
}

/**
 * Devolución de fondo del cajero al oficial. También admite la excepción ya
 * autorizada cuando el monto supera un tope configurado.
 */
export interface CashFundReturnForm {
  cashSessionId: string;
  amount: number;
  reason: string;
  denominationLines: CashDenominationEntry[];
  limitExceptionId?: string;
}

export interface CashDeliveryConfirmForm {
  confirmedAmount: number;
  reason: string;
  denominationLines: CashDenominationEntry[];
}

// --- Límites operativos y excepciones ------------------------------------

/**
 * Los tres topes son texto decimal exacto ("50000.00"). Se capturan en inputs
 * de texto con patrón decimal, nunca en `type="number"`, para que el importe
 * llegue al backend tal cual lo escribió la persona.
 */
export interface CashLimitPolicyForm {
  scopeType: CashLimitScopeType;
  branchId: string;
  vaultId: string;
  subjectUserId: string;
  currency: string;
  operationType: CashLimitPolicyOperationType;
  maxSingleAmount: string;
  maxDailyTotal: string;
  maxCustodyCash: string;
  effectiveFrom: string;
  effectiveUntil: string;
  changeReason: string;
}

export interface CashLimitExceptionRequestForm {
  branchId: string;
  vaultId: string;
  currency: string;
  operationType: CashLimitOperationType;
  limitKind: CashLimitKind;
  /** Solo para mostrar: el backend recalcula límite y diferencia. */
  limitAmount: string;
  requestedAmount: string;
  differenceAmount: string;
  reason: string;
}

/**
 * La contraseña vive únicamente en este objeto en memoria mientras el diálogo
 * está abierto y se limpia al enviar: nunca se registra ni se persiste.
 */
export interface CashLimitExceptionDecisionForm {
  decision: 'APPROVED' | 'REJECTED';
  reason: string;
  password: string;
  totpCode: string;
}

export function denominationEntries(
  denominations: readonly CashDenomination[]
): CashDenominationEntry[] {
  return denominations.map((denomination) => ({
    denominationId: denomination.id,
    faceValue: denomination.faceValue,
    kind: denomination.kind,
    quantity: 0
  }));
}

export function denominationLinesTotal(entries: readonly CashDenominationEntry[]): number {
  return roundMoney(
    entries.reduce((total, entry) => total + entry.faceValue * (entry.quantity || 0), 0)
  );
}

export function nonZeroDenominationLines(
  entries: readonly CashDenominationEntry[]
): Array<{ denominationId: string; quantity: number }> {
  return entries
    .filter((entry) => entry.quantity > 0)
    .map((entry) => ({ denominationId: entry.denominationId, quantity: entry.quantity }));
}

/**
 * Solicitud de transferencia. Angular solo prepara el hecho; el backend
 * resuelve bóvedas, moneda y quién puede participar.
 */
export interface CashTransferRequestForm {
  recoverySessionId?: string;
  transferType: CashTransferType;
  sourceBranchId: string;
  destinationBranchId: string;
  senderUserId: string;
  receiverUserId: string;
  cashRegisterId: string;
  amount: number;
  reason: string;
  isExtraordinary: boolean;
  extraordinaryReason: string;
}

/** Conteo físico declarado al despachar o al confirmar la recepción. */
export interface CashTransferCountForm {
  denominationLines: CashDenominationEntry[];
}

/** Solicitud de arqueo sorpresa. Exige reautenticación del supervisor. */
export interface CashAuditRequestForm {
  auditType: CashAuditType;
  branchId: string;
  cashRegisterId: string;
  custodianUserId: string;
  password: string;
  totpCode: string;
}

export interface CashAuditResolutionForm {
  result: 'APPROVED' | 'OBSERVED' | 'ESCALATED';
  resolutionNotes: string;
  password: string;
  totpCode: string;
}

/**
 * Cambio de caja de un cajero, dentro de su sucursal.
 *
 * No lleva sucursal: cambiar de sucursal se decide en Usuarios, no aquí.
 */
export interface CashCashierTransferForm {
  assignmentId: string;
  cashRegisterId: string;
  reason: string;
}
