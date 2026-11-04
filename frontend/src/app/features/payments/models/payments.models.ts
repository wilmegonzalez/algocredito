import type { PaymentClassification } from '../../../shared/models/payment.models';

export type { PaymentClassification } from '../../../shared/models/payment.models';

export interface Payment {
  id: string;
  receiptNumber: string;
  amount: number;
  currency: string;
  paymentDate: string;
  method: string;
  paymentType: 'INSTALLMENT' | 'PRINCIPAL';
  principalStrategy?: 'REDUCE_TERM' | 'REDUCE_PAYMENT';
  reference?: string;
  loanId: string;
  loanNumber: string;
  clientName: string;
  receivedBy: string;
  recordedBy?: string;
  collectedBy?: string | null;
  responsibleUser?: string | null;
  collectionBranchId?: string | null;
  collectionBranchName?: string | null;
  cashSessionId?: string | null;
  cashRegisterId?: string | null;
  paymentChannel?: string | null;
  cashLinkStatus?: string | null;
  attributionSource?: string | null;
  idempotencyKey?: string;
  idempotentReplay?: boolean;
  deviceId?: string;
  latitude?: number;
  longitude?: number;
  evidenceUrls?: string[];
  status: 'CONFIRMED' | 'VOIDED';
  voidedAt?: string;
  voidedBy?: string;
  voidReason?: string;
  classification: PaymentClassification;
  operationalDate: string;
  isOperationalToday: boolean;
  balanceBefore: number;
  balanceAfter: number;
  hasReceipt?: boolean;
  scheduleChange?: {
    previousRemainingInstallments: number;
    newRemainingInstallments: number;
    previousInstallmentAmount: number;
    newInstallmentAmount: number;
    interestSavings: number;
  };
}

export interface ReceiptEmailStatus {
  state: 'NONE' | 'QUEUED' | 'RETRYING' | 'SENT' | 'FAILED' | 'NO_RECIPIENT' | 'OPTED_OUT' | 'NOT_SENT';
  hasEmail: boolean;
  reason: string | null;
  recipient: string | null;
  sentAt: string | null;
  automaticEnabled: boolean;
  outboundEmailEnabled: boolean;
  canSend: boolean;
}

export interface PaymentReceipt {
  receiptNumber: string;
  paymentDate: string;
  operationalDate: string;
  status: 'CONFIRMED' | 'VOIDED';
  classification: PaymentClassification;
  company: {
    name: string;
    legalName?: string;
    taxId?: string;
    phone?: string;
    address?: string;
  };
  client: { name: string; documentNumber?: string };
  loan: { id: string; number: string };
  currency: string;
  amount: number;
  allocation: {
    capital: number;
    interest: number;
    lateFee: number;
    charges: number;
    other: number;
  };
  balanceBefore: number;
  balanceAfter: number;
  nextPaymentDate?: string;
  overdueInstallmentsAfter: number | null;
  method: string;
  reference?: string;
  receivedBy: string;
  notes?: string;
  voidedAt?: string;
  voidedBy?: string;
  voidReason?: string;
  legacyReconstructed?: boolean;
  historicalNotice?: string;
  /** Caja por la que entró el cobro, si hubo jornada. */
  register?: { name?: string | null; code?: string | null } | null;
  /** Quien atendió, con su código humano, tal como eran al cobrar. */
  cashier?: { name: string; code?: string | null } | null;
  /**
   * Solo recibos emitidos desde la 158 con jornada de caja: operación de
   * ingreso (CJ) de la empresa, o null si el cobro no entró como efectivo.
   * Los recibos anteriores no lo tienen y se presentan como antes.
   */
  cashInfo?: { incomeOperationCode: string | null } | null;
}

/**
 * Resumen de un cobro antes de confirmarlo.
 *
 * Lo calcula el backend con la **misma** función que aplica el cobro, así
 * que lo que se muestra aquí es exactamente lo que va a ocurrir. No se
 * recalcula nada en el navegador.
 */
export interface PaymentPreview {
  loanId: string;
  loanNumber: string;
  clientName: string;
  currency: string;
  operationalDate: string;
  amount: number;
  paymentType: 'INSTALLMENT' | 'PRINCIPAL';
  allocation: {
    capital: number;
    interest: number;
    lateFee: number;
    charges: number;
    other: number;
  };
  balanceBefore: number;
  balanceAfter: number;
  /** Solo es definitivo antes de confirmar para pagos de cuota. */
  balanceAfterFinal: boolean;
  installmentsSettled: number;
  installmentsTouched: number;
  overdueInstallmentsAfter: number;
  nextPaymentDate: string | null;
  nextPaymentAmount: number | null;
  /** Un abono a capital reprograma el préstamo al confirmarlo. */
  reschedules: boolean;
  /** Motivos por los que el cobro sería rechazado. Vacío significa que procede. */
  blockers: string[];
  /**
   * Cierre 2H: huella de esta intención (préstamo, modalidad, importe, día y reparto).
   * Se devuelve tal cual al confirmar; si el préstamo cambió, el servidor responde 409.
   */
  intentToken?: string;
  /** Cuotas que recibe este cobro y cómo quedan (vacío en un abono a capital). */
  intentTargets?: PaymentIntentTarget[];
}

export interface PaymentIntentTarget {
  installmentNumber: number;
  amount: string;
  newStatus: 'PAID' | 'PARTIAL';
}

/** Lo que haría ahora el mismo importe, según el 409 PAYMENT_INTENT_STALE. */
export interface StalePaymentIntent {
  operationalDate: string;
  balance: string;
  targets: PaymentIntentTarget[];
}

export interface PaymentDueContext {
  loanId: string;
  currency: string;
  loanStatus: string;
  operationalDate: string;
  balance: number;
  kind: 'OVERDUE' | 'DUE_TODAY' | 'UPCOMING' | 'NONE';
  /** Total para poner al día lo seleccionado: saldo de cuotas + mora. */
  amount: number | null;
  /** Desglose que el servidor ya calculó; la pantalla no lo recompone. */
  breakdown: {
    installmentsAmount: number;
    lateFeeAmount: number;
    chargesAmount: number;
  };
  installments: Array<{
    id: string;
    installmentNumber: number;
    dueDate: string;
    outstandingAmount: number;
    lateFeeAmount: number;
    settlementAmount: number;
    /**
     * Importe para completar las cuotas exigibles hasta esta, en orden. Si
     * falta, la pantalla no ofrece completar cuotas (no lo suma ella).
     */
    cumulativeSettlementAmount?: number;
  }>;
  /**
   * Cierre 2H (2H-02): débito automático vigente del préstamo. Solo avisa; no bloquea
   * el pago manual ni expone datos de la cuenta.
   */
  autoDebit?: { active: boolean; pendingExecution: boolean; lastChargedOn: string | null };
}

/** Página de pagos que devuelve `GET /api/payments`. */
export interface PaymentsPage {
  items: Payment[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
