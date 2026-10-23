import type { CurrencyAmount } from '../../../shared/models/common.models';
import type {
  Installment,
  Loan,
  LoanDetail
} from '../../loans/models/loans.models';
import type { ConfirmationSummaryRow } from '../../../core/confirmation.service';
import { formatMoney } from '../../../shared/utils/currency';
import { apiErrorMessage as presentedApiErrorMessage } from '../../../shared/utils/ui-error';
import type {
  Payment, PaymentDueContext, PaymentIntentTarget, PaymentPreview, PaymentReceipt, StalePaymentIntent
} from '../models/payments.models';
import type {
  EmptyPaymentFormSeed,
  PaymentCreatePayload,
  PaymentForm,
  PaymentFormType,
  PaymentRequirements,
  PrincipalPaymentStrategy
} from './payments-page.types';

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  CASH: 'Efectivo',
  TRANSFER: 'Transferencia',
  BANK_DEPOSIT: 'Depósito bancario',
  CARD: 'Tarjeta',
  CHECK: 'Cheque',
  DIRECT_DEBIT: 'Débito automático',
  DIGITAL: 'Pago digital',
  OTHER: 'Otro',
  // 170: cobro con fondos de una cuenta del prestatario (fuente «Cuenta del cliente»).
  CUSTOMER_ACCOUNT: 'Débito a cuenta del cliente'
};

const RECEIPT_CLASSIFICATION_LABELS: Record<
  PaymentReceipt['classification'],
  string
> = {
  INSTALLMENT_REGULAR: 'Pago de cuota regular',
  INSTALLMENT_PARTIAL: 'Pago parcial de cuota',
  INSTALLMENT_OVERDUE: 'Pago de cuota vencida',
  PRINCIPAL_PREPAYMENT: 'Abono anticipado a capital',
  PAYOFF: 'Pago total / liquidación'
};

export function createEmptyPaymentForm(
  seed: EmptyPaymentFormSeed
): PaymentForm {
  return {
    loanId: '',
    amount: null,
    method: 'CASH',
    cashSessionId: '',
    paymentType: 'INSTALLMENT',
    principalStrategy: null,
    reference: '',
    notes: '',
    collectedByUserId: '',
    collectorIsRecorder: true,
    idempotencyKey: seed.idempotencyKey,
    deviceId: seed.deviceId,
    latitude: null,
    longitude: null,
    evidenceUrls: [],
    evidenceIds: []
  };
}

export function createPaymentPayload(form: PaymentForm): PaymentCreatePayload {
  return {
    ...form,
    cashSessionId: form.cashSessionId || null,
    collectedByUserId: form.collectorIsRecorder
      ? null
      : form.collectedByUserId
  };
}

/**
 * Cierre 2H (2H-01): la huella que se confirma es la de la previsualización de este
 * mismo préstamo, modalidad e importe. Si no la hay (cargando, falló o es de otra
 * cifra), no se confirma: se pide el resumen otra vez. El navegador no la calcula.
 */
export function confirmedIntent(
  preview: PaymentPreview | null,
  form: Pick<PaymentForm, 'loanId' | 'paymentType' | 'amount'>
): string | null {
  if (!preview?.intentToken) return null;
  return preview.loanId === form.loanId && preview.paymentType === form.paymentType
    && preview.amount === Number(form.amount)
    ? preview.intentToken
    : null;
}

/** Lo que el servidor dice que haría ahora el mismo importe (409 PAYMENT_INTENT_STALE). */
export function staleIntentFromError(errorResponse: unknown): StalePaymentIntent | null {
  if (!isRecord(errorResponse)) return null;
  const body = errorResponse['error'];
  if (!isRecord(body) || body['code'] !== 'PAYMENT_INTENT_STALE') return null;
  const details = body['details'];
  const current = isRecord(details) ? details['current'] : null;
  return isRecord(current) && Array.isArray(current['targets']) ? current as unknown as StalePaymentIntent : null;
}

/** Texto para quien cobra: qué revisó y a dónde iría ahora el mismo importe. Las cifras son del servidor. */
export function intentChangeMessage(
  reviewed: PaymentIntentTarget[] | undefined,
  current: StalePaymentIntent,
  money: (value: number) => string
): string {
  const describe = (targets: PaymentIntentTarget[]) => targets.length
    ? targets.map((item) => `cuota ${item.installmentNumber} ${item.newStatus === 'PAID' ? 'completa' : 'en parte'} (${money(Number(item.amount))})`).join(', ')
    : 'abono a capital';
  return `El préstamo cambió desde que revisaste el pago. Revisaste: ${describe(reviewed ?? [])}. `
    + `Ahora el mismo importe iría a: ${describe(current.targets)}; saldo actual ${money(Number(current.balance))}. `
    + 'No se registró nada. Confirma de nuevo solo si el cliente está de acuerdo.';
}

export function loansWithOutstandingBalance(loans: Loan[]): Loan[] {
  return loans.filter((loan) => loan.balance > .01);
}

export function paymentReceiptCount(payments: Payment[]): number {
  return payments.filter((payment) => payment.hasReceipt).length;
}

export function pendingLoanInstallments(
  loan: Pick<LoanDetail, 'installments'> | null
): Installment[] {
  return loan?.installments.filter((item) => item.status !== 'PAID') ?? [];
}

export function nextPendingLoanInstallment(
  loan: Pick<LoanDetail, 'installments'> | null
): Installment | undefined {
  return pendingLoanInstallments(loan)[0];
}

export function loanBalanceForPayment(
  loanDetail: Pick<LoanDetail, 'balance'> | null,
  loans: Loan[],
  loanId: string
): number {
  return loanDetail?.balance
    ?? loans.find((loan) => loan.id === loanId)?.balance
    ?? 0;
}

export function loanCurrencyForPayment(
  loanDetail: Pick<LoanDetail, 'currency'> | null,
  loans: Loan[],
  loanId: string,
  organizationCurrency: string | undefined
): string {
  return loanDetail?.currency
    ?? loans.find((loan) => loan.id === loanId)?.currency
    ?? organizationCurrency
    ?? 'DOP';
}

export function personInitials(name: string): string {
  return name
    .split(' ')
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase();
}

export function paymentMethodLabel(value: string): string {
  return PAYMENT_METHOD_LABELS[value] ?? value;
}

/**
 * Quién recibió el dinero, si consta.
 *
 * `collectedBy` es una declaración: alguien dijo que lo recibió. El
 * responsable de cartera es una deducción del sistema, así que se enseña
 * nombrándola como tal y no como si lo hubiera declarado esa persona.
 */
export function paymentCollectorName(
  payment: Pick<Payment, 'collectedBy'>
): string {
  return payment.collectedBy?.trim() || '';
}

/**
 * La línea de apoyo de la columna: quién registró, o de dónde sale la
 * atribución cuando nadie declaró haber recibido el dinero.
 */
export function paymentAttributionNote(
  payment: Pick<
    Payment, 'collectedBy' | 'recordedBy' | 'responsibleUser' | 'attributionSource'
  >
): string {
  const registrador = payment.recordedBy?.trim() || '';
  if (payment.collectedBy?.trim()) {
    return registrador && registrador !== payment.collectedBy
      ? `Registrado por ${registrador}`
      : 'Lo registró la misma persona';
  }
  const responsable = payment.responsibleUser?.trim() || '';
  if (payment.attributionSource === 'PORTFOLIO_HISTORY' && responsable) {
    return `Cartera de ${responsable} · registrado por ${registrador || 'la empresa'}`;
  }
  return registrador
    ? `Registrado por ${registrador}`
    : 'Sin registro de quién lo capturó';
}

/**
 * De qué color se pinta la etiqueta del tipo de pago.
 *
 * Se decide por la clasificación, que es la misma que decide el texto. Antes
 * el color venía de `paymentType`: dos liquidaciones idénticas en pantalla
 * salían de distinto color según se hubieran cobrado como cuota o como abono
 * a capital, y el color pasaba a significar algo que la etiqueta no decía.
 *
 * La liquidación tiene tono propio: cerrar un crédito no es ni una cuota más
 * ni un abono parcial.
 */
export function paymentKindTone(
  payment: Pick<Payment, 'classification' | 'paymentType'>
): 'INSTALLMENT' | 'PRINCIPAL' | 'PAYOFF' {
  if (payment.classification === 'PAYOFF') return 'PAYOFF';
  if (payment.classification === 'PRINCIPAL_PREPAYMENT') return 'PRINCIPAL';
  if (payment.classification) return 'INSTALLMENT';
  // Sin clasificación —pagos anteriores a que existiera— se cae al tipo.
  return payment.paymentType === 'PRINCIPAL' ? 'PRINCIPAL' : 'INSTALLMENT';
}

export function paymentListTypeLabel(payment: Payment): string {
  const labels: Record<Payment['classification'], string> = {
    INSTALLMENT_REGULAR: 'Cuota regular',
    INSTALLMENT_PARTIAL: 'Cuota parcial',
    INSTALLMENT_OVERDUE: 'Cuota vencida',
    PRINCIPAL_PREPAYMENT: payment.principalStrategy === 'REDUCE_TERM'
      ? 'Capital · plazo'
      : 'Capital · cuota',
    PAYOFF: 'Liquidación'
  };
  return labels[payment.classification]
    ?? (payment.paymentType === 'PRINCIPAL' ? 'Abono a capital' : 'Cuota');
}

export function installmentPaymentStatusLabel(
  installment: Installment,
  operationalDate: string | undefined
): string {
  if (installment.isOverdue) return 'VENCIDA';
  if (
    installment.status !== 'PAID'
    && installment.dueDate.slice(0, 10) === operationalDate
  ) return 'VENCE HOY';
  return installment.status === 'PARTIAL' ? 'PARCIAL' : 'PENDIENTE';
}

export function receiptClassificationLabel(
  value: PaymentReceipt['classification']
): string {
  return RECEIPT_CLASSIFICATION_LABELS[value];
}

export function paymentConfirmationDescription(
  paymentType: PaymentFormType,
  principalStrategy: PrincipalPaymentStrategy | null
): string {
  return paymentType === 'PRINCIPAL'
    ? principalStrategy === 'REDUCE_TERM'
      ? 'Abono a capital para reducir la cantidad de cuotas'
      : 'Abono a capital para reducir el monto de la cuota'
    : 'Pago de cuota pendiente';
}

export function principalPaymentBlockMessage(
  paymentType: PaymentFormType,
  loan: Pick<LoanDetail, 'installments'> | null
): string {
  if (paymentType !== 'PRINCIPAL' || !loan) return '';
  const pendingInstallments = pendingLoanInstallments(loan);
  const partial = pendingInstallments.find((item) => item.status === 'PARTIAL');
  if (partial) {
    return `La cuota #${partial.installmentNumber} tiene un pago parcial. Completa su saldo desde “Pagar cuota pendiente” antes de abonar a capital.`;
  }
  const overdue = pendingInstallments.find((item) => item.isOverdue);
  return overdue
    ? `La cuota #${overdue.installmentNumber} está vencida. Debes completarla antes de abonar a capital.`
    : '';
}

export function paymentRequirementMessage(
  form: PaymentForm,
  requirements: PaymentRequirements
): string {
  if (requirements.cashSessionRequired && !form.cashSessionId) {
    return 'Debes abrir o seleccionar una jornada de caja antes de registrar este cobro.';
  }
  if (requirements.evidenceRequired && form.evidenceIds.length === 0) {
    return 'Este método de pago requiere una evidencia validada.';
  }
  if (
    form.paymentType === 'PRINCIPAL'
    && requirements.principalBlockMessage
  ) {
    return requirements.principalBlockMessage;
  }
  return '';
}

export function apiErrorMessage(errorResponse: unknown, fallback: string): string {
  if (!isRecord(errorResponse)) return fallback;
  const body = errorResponse['error'];
  if (!isRecord(body)) return fallback;
  const message = body['message'];
  return typeof message === 'string' ? message : fallback;
}

/*
 * Un error de validación del servidor llega por campo («amount: Required»).
 * Eso no le dice al cajero qué hacer; esto sí. Los campos que no están
 * aquí se nombran por su etiqueta para no enseñar nunca el nombre técnico.
 */
const PAYMENT_FIELD_MESSAGES: Record<string, string> = {
  loanId: 'Selecciona el préstamo al que se aplica el pago.',
  amount: 'Indica el monto recibido: debe ser mayor que cero.',
  method: 'Elige la forma de pago.',
  cashSessionId: 'Selecciona la jornada de caja en la que entra este cobro.',
  reference: 'Escribe la referencia de la operación (número de transferencia, cheque o depósito).',
  collectedByUserId: 'Indica quién recibió el pago.',
  evidenceIds: 'Adjunta la evidencia del pago antes de continuar.',
  principalStrategy: 'Elige si el abono reduce la cantidad de cuotas o el monto de cada cuota.',
  idempotencyKey: 'Vuelve a abrir el formulario e intenta registrar el pago de nuevo.'
};

const PAYMENT_FIELD_LABELS: Record<string, string> = {
  notes: 'Notas', deviceId: 'dispositivo', latitude: 'ubicación', longitude: 'ubicación',
  evidenceUrls: 'evidencia', paymentType: 'tipo de pago'
};

/** Frases genéricas del validador que no ayudan a nadie. */
const GENERIC_VALIDATION = /^(required|invalid|invalid input|expected .*|string must .*|number must .*|invalid_type|too_small|too_big|invalid uuid)$/i;

export function paymentFieldErrorMessage(field: string, raw: string): string {
  // Un mensaje concreto del servidor manda; lo genérico se traduce a qué hacer.
  if (raw && !GENERIC_VALIDATION.test(raw.trim())) return raw;
  const known = PAYMENT_FIELD_MESSAGES[field];
  if (known) return known;
  return `Revisa el campo «${PAYMENT_FIELD_LABELS[field] ?? field}».`;
}

export function paymentErrorMessage(errorResponse: unknown): string {
  if (!isRecord(errorResponse)) return 'No pudimos registrar el pago.';
  const body = errorResponse['error'];
  if (!isRecord(body)) return 'No pudimos registrar el pago.';

  const errors = body['errors'];
  const fieldMessage = isRecord(errors)
    ? Object.entries(errors)
      .flatMap(([field, messages]) => stringArray(messages)
        .filter((raw) => Boolean(raw))
        .map((raw) => paymentFieldErrorMessage(field, raw)))
      .find((message) => Boolean(message))
    : undefined;
  const globalMessage = stringArray(body['globalErrors'])
    .find((message) => Boolean(message) && !GENERIC_VALIDATION.test(message.trim()));
  if (fieldMessage ?? globalMessage) return (fieldMessage ?? globalMessage)!;
  // Con código estable, el mensaje queda recordado con su título y su acción («Ver mi jornada»).
  return presentedApiErrorMessage(errorResponse, 'No pudimos registrar el pago.');
}

/**
 * Con varias cuotas exigibles, lo que cuenta es cuántas completa este monto,
 * no cuántas hay. Lo dice el resumen del servidor; sin él solo se informa lo
 * que falta para ponerse al día.
 */
function multipleInstallmentsSummary(
  count: number,
  catchUpAmount: number,
  preview: PaymentPreview | null | undefined,
  money: (value: number) => string
): string {
  if (!preview || preview.blockers.length) {
    return `${count} cuotas exigibles · ${money(catchUpAmount)} para ponerse al día`;
  }
  const settled = preview.installmentsSettled;
  const completes = settled > 0
    ? `Completa ${settled} de ${count} cuotas exigibles`
    : `Pago parcial · ${count} cuotas exigibles`;
  return preview.overdueInstallmentsAfter > 0
    ? `${completes} · seguirán vencidas ${preview.overdueInstallmentsAfter}`
    : completes;
}

/**
 * Lo que se lee antes de registrar: cliente, préstamo, cuota, cómo se
 * reparte el dinero y cuánto se recibe. Todas las cifras vienen del resumen
 * que calculó el servidor; aquí no se suma nada.
 */
export function paymentConfirmationSummary(input: {
  form: PaymentForm;
  preview: PaymentPreview | null;
  clientName: string;
  loanNumber: string;
  currency: string;
  dueContext: PaymentDueContext | null;
  cashSessionLabel: string;
}): ConfirmationSummaryRow[] {
  const money = (value: number) => formatMoney(value, input.currency);
  const rows: ConfirmationSummaryRow[] = [
    { label: 'Cliente', value: input.clientName },
    { label: 'Préstamo', value: input.loanNumber }
  ];
  const preview = input.preview;
  if (preview) rows.push({ label: 'Saldo actual', value: money(preview.balanceBefore) });
  if (input.form.paymentType === 'INSTALLMENT') {
    const installments = input.dueContext?.installments ?? [];
    if (installments.length) {
      rows.push({
        label: installments.length > 1 ? 'Cuotas' : 'Cuota',
        value: installments.length > 1
          ? multipleInstallmentsSummary(installments.length, input.dueContext!.amount ?? 0, preview, money)
          : `#${installments[0].installmentNumber} · vence ${installments[0].dueDate.slice(0, 10)}`
      });
    }
  } else {
    rows.push({
      label: 'Abono a capital',
      value: input.form.principalStrategy === 'REDUCE_PAYMENT' ? 'Reduce el monto de cada cuota' : 'Reduce la cantidad de cuotas'
    });
  }
  if (preview && !preview.blockers.length) {
    rows.push({ label: 'Capital', value: money(preview.allocation.capital) });
    rows.push({ label: 'Interés', value: money(preview.allocation.interest) });
    if (preview.allocation.lateFee > 0) rows.push({ label: 'Mora', value: money(preview.allocation.lateFee) });
    const other = preview.allocation.charges + preview.allocation.other;
    if (other > 0) rows.push({ label: 'Cargos y otros', value: money(other) });
    if (preview.balanceAfterFinal) rows.push({ label: 'Saldo después', value: money(preview.balanceAfter) });
  }
  rows.push({ label: 'Total a recibir', value: money(Number(input.form.amount ?? 0)), emphasis: true });
  rows.push({ label: 'Forma de pago', value: paymentMethodLabel(input.form.method) });
  if (input.cashSessionLabel) rows.push({ label: 'Jornada', value: input.cashSessionLabel });
  if (input.form.reference) rows.push({ label: 'Referencia', value: input.form.reference });
  return rows;
}

export function groupPaymentsByCurrency(payments: Payment[]): CurrencyAmount[] {
  const totals = new Map<string, number>();
  payments.forEach((payment) => {
    totals.set(
      payment.currency,
      (totals.get(payment.currency) ?? 0) + payment.amount
    );
  });
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amount]) => ({ currency, amount }));
}

export function confirmedPaymentTotals(
  payments: Payment[]
): CurrencyAmount[] {
  return groupPaymentsByCurrency(
    payments.filter((payment) => payment.status === 'CONFIRMED')
  );
}

export function operationalTodayPaymentTotals(
  payments: Payment[]
): CurrencyAmount[] {
  return groupPaymentsByCurrency(
    payments.filter(
      (payment) => payment.status === 'CONFIRMED' && payment.isOperationalToday
    )
  );
}


export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
