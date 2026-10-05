import { isOverdueDate } from '../../shared/date-time.js';
import {
  minorToMoneyNumber,
  moneyToMinor,
  type MoneyInput
} from '../../shared/money.js';

export type PaymentClassification =
  | 'INSTALLMENT_REGULAR'
  | 'INSTALLMENT_PARTIAL'
  | 'INSTALLMENT_OVERDUE'
  | 'PRINCIPAL_PREPAYMENT'
  | 'PAYOFF';

export interface PendingInstallmentPolicyInput {
  id?: string;
  installmentNumber?: number;
  dueDate: string;
  status: string;
  totalAmount: number;
  paidAmount: number;
  /** Interés y cargos de la cuota, para poder nombrar el desglose. */
  interestAmount?: number;
  chargesAmount?: number;
  /**
   * Mora exigible sobre esta cuota a la fecha operativa, en unidades mínimas.
   *
   * Va aparte del total porque no es parte de la cuota: es una penalidad
   * sobre ella. El reparto la cobra antes que nada y sin tocar su saldo, así
   * que poner al día una cuota vencida cuesta saldo + mora.
   */
  lateFeeDueMinor?: bigint;
}

export type DuePaymentKind = 'OVERDUE' | 'DUE_TODAY' | 'UPCOMING' | 'NONE';

export interface DuePaymentSuggestion {
  kind: DuePaymentKind;
  /** Lo que hay que recibir para dejar al día lo seleccionado: saldo + mora. */
  amount: number | null;
  /** Desglose, para que la pantalla no tenga que recomponerlo restando. */
  breakdown: {
    /** Saldo de las cuotas seleccionadas, sin mora. */
    installmentsAmount: number;
    /** Mora acumulada y exigible hoy sobre esas cuotas. */
    lateFeeAmount: number;
    /** Cargos pendientes dentro del saldo de esas cuotas. */
    chargesAmount: number;
  };
  installments: Array<PendingInstallmentPolicyInput & {
    installmentNumber: number;
    outstandingAmount: number;
    lateFeeAmount: number;
    /** Saldo + mora de esta cuota. */
    settlementAmount: number;
  }>;
}

/**
 * Monto sugerido al elegir «Pagar cuota».
 *
 * - si hay deuda exigible, cubre todas las cuotas con fecha hasta hoy;
 * - si está al día, propone solamente la próxima cuota;
 * - sin cuotas pendientes no inventa un monto.
 *
 * El importe incluye la mora exigible. Antes sumaba solo `total - pagado`, y
 * como el reparto cobra la mora primero y sin tocar el saldo de la cuota, ese
 * importe se quedaba corto exactamente en la mora: quien cobraba la cuota
 * entera veía reaparecer un resto de céntimos en la misma cuota, sin
 * explicación. El reparto era correcto; lo que estaba mal era lo que se
 * proponía cobrar.
 *
 * Esta selección vive en backend junto a la política y usa unidades mínimas;
 * Flutter únicamente presenta el resultado.
 */
export function duePaymentSuggestion(
  installments: readonly PendingInstallmentPolicyInput[],
  operationalDate: string
): DuePaymentSuggestion {
  /*
   * Una cuota ya saldada todavía puede deber mora: se devengó mientras estuvo
   * vencida y no desaparece porque se cubriera el principal después. Por eso
   * el filtro mira saldo O mora, no solo saldo.
   */
  const pending = installments
    .filter((item) => moneyToMinor(installmentOutstanding(item)) > 0n
      || (item.lateFeeDueMinor ?? 0n) > 0n)
    .map((item, index) => ({
      ...item,
      installmentNumber: item.installmentNumber ?? index + 1,
      outstandingAmount: installmentOutstanding(item),
      lateFeeAmount: minorToMoneyNumber(item.lateFeeDueMinor ?? 0n),
      settlementAmount: minorToMoneyNumber(
        moneyToMinor(installmentOutstanding(item)) + (item.lateFeeDueMinor ?? 0n)
      )
    }))
    .sort((left, right) => (
      left.dueDate.localeCompare(right.dueDate)
      || left.installmentNumber - right.installmentNumber
    ));
  if (!pending.length) {
    return {
      kind: 'NONE',
      amount: null,
      breakdown: { installmentsAmount: 0, lateFeeAmount: 0, chargesAmount: 0 },
      installments: []
    };
  }
  const due = pending.filter((item) => item.dueDate <= operationalDate);
  const selected = due.length ? due : [pending[0]!];
  const saldoMinor = selected.reduce(
    (total, item) => total + moneyToMinor(item.outstandingAmount),
    0n
  );
  const moraMinor = selected.reduce(
    (total, item) => total + (item.lateFeeDueMinor ?? 0n),
    0n
  );
  const cargosMinor = selected.reduce(
    (total, item) => total + pendingChargesMinor(item),
    0n
  );
  const amountMinor = saldoMinor + moraMinor;
  const kind: DuePaymentKind = due.length
    ? (due.some((item) => item.dueDate < operationalDate)
      ? 'OVERDUE'
      : 'DUE_TODAY')
    : 'UPCOMING';
  return {
    kind,
    amount: minorToMoneyNumber(amountMinor),
    breakdown: {
      installmentsAmount: minorToMoneyNumber(saldoMinor),
      lateFeeAmount: minorToMoneyNumber(moraMinor),
      chargesAmount: minorToMoneyNumber(cargosMinor)
    },
    installments: selected
  };
}

/*
 * Cargos pendientes dentro del saldo de la cuota.
 *
 * No se suman aparte al importe: ya están dentro de `totalAmount`. Se
 * exponen para que la pantalla pueda nombrarlos, porque un cajero que ve
 * «cuota 1.531,32» y cobra 1.531,32 necesita saber qué parte era cargo si
 * después alguien pregunta.
 */
export function pendingChargesMinor(item: {
  totalAmount: MoneyInput;
  paidAmount: MoneyInput;
  interestAmount?: MoneyInput;
  principalAmount?: MoneyInput;
  chargesAmount?: MoneyInput;
}): bigint {
  const cargos = item.chargesAmount !== undefined
    ? moneyToMinor(item.chargesAmount)
    : item.principalAmount !== undefined
      ? moneyToMinor(item.totalAmount) - moneyToMinor(item.principalAmount)
        - moneyToMinor(item.interestAmount ?? 0)
      : 0n;
  if (cargos <= 0n) return 0n;
  const pagado = moneyToMinor(item.paidAmount);
  const interes = moneyToMinor(item.interestAmount ?? 0);
  // El reparto cubre interés antes que cargos: lo pagado tapa primero interés.
  const sobrante = pagado > interes ? pagado - interes : 0n;
  const cubierto = sobrante > cargos ? cargos : sobrante;
  return cargos - cubierto;
}

export function installmentOutstanding(item: PendingInstallmentPolicyInput): number {
  const outstanding = moneyToMinor(item.totalAmount) - moneyToMinor(item.paidAmount);
  return minorToMoneyNumber(outstanding > 0n ? outstanding : 0n);
}

export function blocksPrincipalPrepayment(
  item: PendingInstallmentPolicyInput,
  operationalDate: string
): boolean {
  return principalPrepaymentBlockReason(item, operationalDate) !== null;
}

export type PrincipalPrepaymentBlockReason = 'PARTIAL' | 'OVERDUE';

export function principalPrepaymentBlockReason(
  item: PendingInstallmentPolicyInput,
  operationalDate: string
): PrincipalPrepaymentBlockReason | null {
  if (item.status === 'PARTIAL') return 'PARTIAL';
  if (isOverdueDate(
    item.dueDate,
    installmentOutstanding(item),
    operationalDate
  )) return 'OVERDUE';
  return null;
}

export function classifyPayment(input: {
  paymentType: 'INSTALLMENT' | 'PRINCIPAL';
  amount: number;
  loanOutstanding: number;
  principalRemaining?: number;
  firstInstallment?: PendingInstallmentPolicyInput;
  operationalDate: string;
}): PaymentClassification {
  if (
    input.paymentType === 'PRINCIPAL'
    && input.principalRemaining !== undefined
    && moneyToMinor(input.amount) >= moneyToMinor(input.principalRemaining)
  ) {
    return 'PAYOFF';
  }
  if (moneyToMinor(input.amount) >= moneyToMinor(input.loanOutstanding)) {
    return 'PAYOFF';
  }
  if (input.paymentType === 'PRINCIPAL') return 'PRINCIPAL_PREPAYMENT';
  const installment = input.firstInstallment;
  if (!installment) return 'INSTALLMENT_REGULAR';
  if (isOverdueDate(
    installment.dueDate,
    installmentOutstanding(installment),
    input.operationalDate
  )) return 'INSTALLMENT_OVERDUE';
  if (
    moneyToMinor(input.amount)
    < moneyToMinor(installmentOutstanding(installment))
  ) {
    return 'INSTALLMENT_PARTIAL';
  }
  return 'INSTALLMENT_REGULAR';
}
