/**
 * Cálculo puro del motor contable de cartera (140).
 *
 * El subledger de préstamos (cuotas, pagos, condonaciones) dice lo que el
 * cliente debe; aquí solo se traduce a lo que el mayor debe reconocer en una
 * fecha. Nada de esto toca la base: recibe filas ya leídas y devuelve
 * importes en centavos (`bigint`), nunca en coma flotante. El único valor en
 * coma flotante es la fracción de interés efectivo, que se aplica una sola
 * vez y se redondea al centavo.
 */

import { daysBetween } from '../loans/late-fee.js';

export type RecognitionBasis = 'ACCRUAL' | 'CASH';
export type InterestAccrualMethod = 'DAILY' | 'DUE_DATE';
export type ProductChargeCategory =
  | 'ORIGINATION_FEE' | 'SERVICE_FEE' | 'LEGAL_FEE' | 'INSURANCE' | 'TAX' | 'OTHER';
export type FeeTreatment = 'IMMEDIATE_INCOME' | 'EFFECTIVE_INTEREST' | 'RECEIVABLE' | 'PASS_THROUGH' | 'TAX';

export const PRODUCT_CHARGE_CATEGORIES: ProductChargeCategory[] = [
  'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
];

export interface LoanAccountingPolicy {
  /** null: la empresa nunca publicó una política; rige la de por defecto. */
  version: number | null;
  recognitionBasis: RecognitionBasis;
  interestAccrualMethod: InterestAccrualMethod;
  /** Sin valor no se suspende: ninguna regla regulatoria se impone por defecto. */
  accrualSuspensionDays: number | null;
  feeTreatments: Record<ProductChargeCategory, FeeTreatment>;
}

/**
 * Política por defecto. No es regulatoria: devengo diario (NIIF para PYMES
 * reconoce el interés con el método del interés efectivo, no al cobro),
 * ninguna suspensión por días de atraso, y cada clase de cargo con el
 * tratamiento que su naturaleza sugiere. La empresa la sustituye publicando
 * la suya.
 */
export const DEFAULT_LOAN_ACCOUNTING_POLICY: LoanAccountingPolicy = {
  version: null,
  recognitionBasis: 'ACCRUAL',
  interestAccrualMethod: 'DAILY',
  accrualSuspensionDays: null,
  feeTreatments: {
    ORIGINATION_FEE: 'EFFECTIVE_INTEREST',
    SERVICE_FEE: 'IMMEDIATE_INCOME',
    LEGAL_FEE: 'RECEIVABLE',
    INSURANCE: 'PASS_THROUGH',
    TAX: 'TAX',
    OTHER: 'IMMEDIATE_INCOME'
  }
};

/** El componente de reconocimiento (lado acreedor) de cada tratamiento. */
export const FEE_TREATMENT_COMPONENT = {
  IMMEDIATE_INCOME: 'FEE_RECOGNIZED_INCOME',
  EFFECTIVE_INTEREST: 'FEE_RECOGNIZED_DEFERRED',
  RECEIVABLE: 'FEE_RECOGNIZED_COST_RECOVERY',
  PASS_THROUGH: 'FEE_RECOGNIZED_PASS_THROUGH',
  TAX: 'FEE_RECOGNIZED_TAX'
} as const satisfies Record<FeeTreatment, string>;

export type FeeRecognitionComponent = typeof FEE_TREATMENT_COMPONENT[FeeTreatment];

export interface ScheduleInstallment {
  installmentNumber: number;
  dueDate: string;
  principalMinor: bigint;
  interestMinor: bigint;
  totalMinor: bigint;
  /** Interés y cargos aplicados por pagos confirmados a esta cuota. */
  interestPaidMinor: bigint;
  chargesPaidMinor: bigint;
}

/** Lo que la cuota cobra por encima de capital más interés: sus cargos. */
export function installmentChargesMinor(installment: ScheduleInstallment): bigint {
  const charges = installment.totalMinor - installment.principalMinor - installment.interestMinor;
  return charges > 0n ? charges : 0n;
}

/** Redondeo al entero más cercano (mitad hacia arriba) de a × b / c, todo en bigint. */
export function mulDivRound(a: bigint, b: bigint, c: bigint): bigint {
  if (c === 0n) return 0n;
  const numerator = a * b;
  const sign = (numerator < 0n) !== (c < 0n) ? -1n : 1n;
  const absNumerator = numerator < 0n ? -numerator : numerator;
  const absC = c < 0n ? -c : c;
  return sign * ((absNumerator + absC / 2n) / absC);
}

/**
 * Interés devengado de cada cuota a una fecha.
 *
 * DUE_DATE lo reconoce entero el día que vence. DAILY lo reparte por días
 * naturales entre el inicio de su período (el vencimiento de la cuota
 * anterior, o el desembolso para la primera) y su vencimiento: al vencer está
 * entero. Nunca más del interés de la cuota.
 */
export function accruedInterestByInstallment(input: {
  installments: readonly ScheduleInstallment[];
  startDate: string | null;
  asOf: string;
  method: InterestAccrualMethod;
}): bigint[] {
  const ordered = [...input.installments].sort((left, right) => left.installmentNumber - right.installmentNumber);
  const result: bigint[] = [];
  let previousDue = input.startDate;
  for (const installment of ordered) {
    const start = previousDue;
    previousDue = installment.dueDate;
    if (installment.dueDate <= input.asOf) {
      result.push(installment.interestMinor);
      continue;
    }
    if (input.method === 'DUE_DATE' || !start || start >= installment.dueDate || input.asOf <= start) {
      result.push(0n);
      continue;
    }
    const elapsed = BigInt(daysBetween(start, input.asOf));
    const length = BigInt(daysBetween(start, installment.dueDate));
    result.push(mulDivRound(installment.interestMinor, elapsed, length));
  }
  return result;
}

/** Interés devengado y todavía no cobrado: lo que el mayor tiene por cobrar. */
export function interestReceivableTarget(input: {
  installments: readonly ScheduleInstallment[];
  startDate: string | null;
  asOf: string;
  method: InterestAccrualMethod;
}): bigint {
  const ordered = [...input.installments].sort((left, right) => left.installmentNumber - right.installmentNumber);
  const accrued = accruedInterestByInstallment({ ...input, installments: ordered });
  return ordered.reduce((total, installment, index) => {
    const pending = accrued[index]! - installment.interestPaidMinor;
    return total + (pending > 0n ? pending : 0n);
  }, 0n);
}

/** Cargos del calendario todavía no cobrados. */
export function feeReceivableTarget(installments: readonly ScheduleInstallment[]): bigint {
  return installments.reduce((total, installment) => {
    const pending = installmentChargesMinor(installment) - installment.chargesPaidMinor;
    return total + (pending > 0n ? pending : 0n);
  }, 0n);
}

/** Días de atraso: desde el vencimiento de la cuota impaga más antigua. */
export function daysPastDue(
  installments: ReadonlyArray<{ dueDate: string; totalMinor: bigint; paidMinor: bigint }>,
  asOf: string
): number {
  const overdue = installments
    .filter((installment) => installment.dueDate < asOf && installment.totalMinor > installment.paidMinor)
    .map((installment) => installment.dueDate)
    .sort();
  return overdue.length ? daysBetween(overdue[0]!, asOf) : 0;
}

/**
 * Reparte un importe entre claves según sus pesos, al centavo, por el método
 * del mayor residuo: la suma de las partes es exactamente el importe.
 */
export function splitByWeights<K extends string>(amountMinor: bigint, weights: Array<{ key: K; weight: bigint }>) {
  const positive = weights.filter((item) => item.weight > 0n);
  const totalWeight = positive.reduce((total, item) => total + item.weight, 0n);
  const parts = new Map<K, bigint>();
  if (amountMinor === 0n || totalWeight === 0n) return parts;
  const sign = amountMinor < 0n ? -1n : 1n;
  const absolute = amountMinor * sign;
  const provisional = positive.map((item) => {
    const exact = absolute * item.weight;
    return { key: item.key, floor: exact / totalWeight, remainder: exact % totalWeight };
  });
  let assigned = provisional.reduce((total, item) => total + item.floor, 0n);
  provisional.sort((left, right) => (right.remainder > left.remainder ? 1 : right.remainder < left.remainder ? -1 : 0));
  for (const item of provisional) {
    if (assigned >= absolute) break;
    item.floor += 1n;
    assigned += 1n;
  }
  for (const item of provisional) {
    if (item.floor !== 0n) parts.set(item.key, (parts.get(item.key) ?? 0n) + item.floor * sign);
  }
  return parts;
}

/**
 * Fracción del ingreso por interés efectivo ya devengada a una fecha.
 *
 * La tasa efectiva es la que iguala el valor presente de los flujos
 * contractuales (capital, interés y las comisiones que forman parte del
 * rendimiento) al capital entregado. El ingreso efectivo acumulado a la fecha
 * es el valor presente de lo que falta más lo ya vencido menos el capital; su
 * cociente con el ingreso total dice cuánto de las comisiones diferidas se
 * reconoce. Monótona entre 0 y 1; 1 al vencer el último flujo.
 */
export function effectiveInterestFraction(input: {
  principalMinor: bigint;
  startDate: string;
  asOf: string;
  flows: ReadonlyArray<{ dueDate: string; amountMinor: bigint }>;
}): number {
  const flows = input.flows
    .filter((flow) => flow.amountMinor > 0n)
    .map((flow) => ({ days: Math.max(0, daysBetween(input.startDate, flow.dueDate)), amount: Number(flow.amountMinor) }))
    .sort((left, right) => left.days - right.days);
  const principal = Number(input.principalMinor);
  const total = flows.reduce((sum, flow) => sum + flow.amount, 0);
  if (!flows.length || principal <= 0) return 1;
  const lastDays = flows[flows.length - 1]!.days;
  const now = daysBetween(input.startDate, input.asOf);
  if (now >= lastDays) return 1;
  if (now <= 0) return 0;
  const income = total - principal;
  if (income <= 0) return Math.min(1, Math.max(0, now / Math.max(1, lastDays)));
  const presentValue = (rate: number, at: number) => flows
    .filter((flow) => flow.days > at)
    .reduce((sum, flow) => sum + flow.amount / (1 + rate) ** ((flow.days - at) / 365), 0);
  // Bisección: PV(0) = total > principal y PV decrece con la tasa.
  let low = 0;
  let high = 1;
  while (presentValue(high, 0) > principal && high < 1e6) high *= 2;
  for (let step = 0; step < 200; step += 1) {
    const middle = (low + high) / 2;
    if (presentValue(middle, 0) > principal) low = middle;
    else high = middle;
  }
  const rate = (low + high) / 2;
  const settled = flows.filter((flow) => flow.days <= now).reduce((sum, flow) => sum + flow.amount, 0);
  const earned = presentValue(rate, now) + settled - principal;
  return Math.min(1, Math.max(0, earned / income));
}

/** Aplica una fracción a un importe, redondeado al centavo. */
export function fractionOf(amountMinor: bigint, fraction: number): bigint {
  if (fraction >= 1) return amountMinor;
  if (fraction <= 0) return 0n;
  const scale = 1_000_000_000n;
  return mulDivRound(amountMinor, BigInt(Math.round(fraction * Number(scale))), scale);
}

export interface CreditLossBucket {
  minDaysPastDue: number;
  ratePercent: string;
}

/** La tasa del tramo más alto que el atraso alcanza; sin tramo, cero. */
export function provisionRate(buckets: readonly CreditLossBucket[], dpd: number): string {
  const applicable = buckets
    .filter((bucket) => bucket.minDaysPastDue <= dpd)
    .sort((left, right) => right.minDaysPastDue - left.minDaysPastDue);
  return applicable[0]?.ratePercent ?? '0';
}

/** Porcentaje (hasta cuatro decimales) de un importe, redondeado al centavo. */
export function percentOfMinor(amountMinor: bigint, percent: string): bigint {
  const [whole, decimals = ''] = percent.split('.');
  const scaled = BigInt(`${whole}${decimals.padEnd(4, '0').slice(0, 4)}`);
  return mulDivRound(amountMinor, scaled, 1_000_000n);
}
