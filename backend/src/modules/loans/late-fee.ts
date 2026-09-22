/**
 * Cuánta mora debe una cuota vencida.
 *
 * Se calcula al vuelo desde la cuota, no se acumula en ninguna tabla. Guardar
 * un saldo de mora obligaría a recorrer la cartera cada noche para irlo
 * subiendo, y cualquier noche fallida dejaría cifras viejas cobrándose como
 * si fueran de hoy. Derivarla de la fecha operativa la hace siempre correcta
 * y siempre reproducible.
 *
 * Todo en centavos y `bigint`: el interés de mora sobre un saldo se multiplica
 * por días y se divide por un año, y esa cadena en coma flotante se lleva
 * centavos que luego nadie encuentra.
 */

import { moneyToMinor, type MoneyInput } from '../../shared/money.js';

/**
 * Días naturales entre dos fechas ISO cortas.
 *
 * En UTC a propósito: con la hora local, un cambio de horario de verano hace
 * que un día dure 23 o 25 horas y el redondeo se lleva un día entero de mora.
 */
export function daysBetween(from: string, to: string): number {
  const [desdeAno, desdeMes, desdeDia] = from.split('-').map(Number);
  const [hastaAno, hastaMes, hastaDia] = to.split('-').map(Number);
  return Math.round(
    (
      Date.UTC(hastaAno!, hastaMes! - 1, hastaDia!)
      - Date.UTC(desdeAno!, desdeMes! - 1, desdeDia!)
    ) / 86_400_000
  );
}

/** Cómo corre la mora en un producto. */
export type LateFeeMode = 'FLAT' | 'DAILY';

/** Base de días para prorratear, la misma que usa el interés del préstamo. */
export type LateFeeDayCount = 'ACTUAL_365' | 'ACTUAL_360' | 'THIRTY_360';

export interface LateFeeTerms {
  /**
   * En FLAT es el porcentaje del saldo vencido que se cobra una vez.
   * En DAILY es la tasa **anual** que se prorratea por día de atraso.
   */
  percent: MoneyInput;
  /** Penalidad fija, una sola vez sobre la cuota vencida más antigua. */
  fixedPenalty: MoneyInput;
  /** NULL o ausente equivale a FLAT: la conducta anterior a la 089. */
  mode?: LateFeeMode | null;
  /** Días que el producto perdona antes de que empiece a correr. */
  graceDays?: number | null;
  dayCount?: LateFeeDayCount | null;
}

export interface LateFeeInput {
  terms: LateFeeTerms;
  /** Lo que queda por pagar de la cuota. Si es cero, no hay mora. */
  overdueBalanceMinor: bigint;
  /** Días transcurridos desde el vencimiento hasta la fecha operativa. */
  daysOverdue: number;
  /** La penalidad fija solo la carga la cuota vencida más antigua. */
  isOldestOverdue: boolean;
  /** Mora ya cobrada de esta cuota. */
  paidMinor?: bigint;
  /** Mora perdonada de esta cuota. */
  waivedMinor?: bigint;
  /**
   * Lo pagado al calendario de esta cuota después de su vencimiento, con el
   * día de atraso en que entró cada pago. Solo importa en modo DAILY: la mora
   * de cada día corre sobre el saldo que la cuota tenía **ese** día, no sobre
   * el de hoy. Sin este dato, un abono parcial encogía la base hacia atrás y
   * la mora ya cobrada sobre el saldo anterior «pagaba» los días siguientes:
   * la cuota dejaba de devengar durante semanas. Ausente o vacío equivale a
   * una cuota que no recibió pagos desde que venció.
   */
  schedulePayments?: ReadonlyArray<{ daysAfterDue: number; amountMinor: bigint }>;
}

export interface LateFeeBreakdown {
  /** Días que de verdad devengan, ya descontada la gracia. */
  chargeableDays: number;
  /** Lo devengado en total, antes de restar lo cobrado y lo perdonado. */
  accruedMinor: bigint;
  waivedMinor: bigint;
  paidMinor: bigint;
  /** Lo que queda por cobrar. Nunca negativo. */
  outstandingMinor: bigint;
}

const DIVISOR: Record<LateFeeDayCount, bigint> = {
  ACTUAL_365: 365n,
  ACTUAL_360: 360n,
  // Los meses de treinta días también suman trescientos sesenta al año.
  THIRTY_360: 360n
};

/** Porcentaje sobre centavos, redondeado al centavo más cercano. */
function percentOfMinor(baseMinor: bigint, percent: MoneyInput): bigint {
  // El porcentaje se escala a diezmilésimas para admitir 2,875 % sin perder
  // el último dígito.
  const escalado = BigInt(Math.round(Number(percent) * 10_000));
  const numerador = baseMinor * escalado;
  const denominador = 1_000_000n;
  return (numerador + denominador / 2n) / denominador;
}

/**
 * Los días que devengan mora.
 *
 * La gracia se descuenta, no se usa como interruptor: pasado el día de gracia
 * la mora corre desde ese día, no desde el vencimiento. Cobrar hacia atrás los
 * días perdonados haría que la gracia no perdonara nada.
 */
export function chargeableLateDays(
  daysOverdue: number,
  graceDays?: number | null
): number {
  const gracia = Math.max(0, Math.trunc(Number(graceDays ?? 0)));
  return Math.max(0, Math.trunc(daysOverdue) - gracia);
}

/**
 * Σ saldo × días sobre los días que devengan.
 *
 * El día `d` de atraso (1 = el siguiente al vencimiento) corre sobre el saldo
 * que la cuota tenía ese día: el de hoy más todo lo que se le pagó **ese día o
 * después**. Un pago entrado el día `p` deja de contar a partir del día `p+1`;
 * el propio día `p` se devenga entero sobre el saldo anterior, que es
 * exactamente lo que ese cobro liquidó como mora al entrar. Así, un segundo
 * cobro el mismo día ve la misma mora que el primero, y al día siguiente solo
 * corre el saldo que quedó.
 *
 * En forma cerrada: saldo de hoy × días que devengan, más cada pago × los
 * días que devengan hasta el día en que entró. Es la misma cuenta que hace el
 * análisis de cartera en SQL, término a término.
 */
export function balanceDaysNumerator(input: LateFeeInput): bigint {
  const totalDays = Math.max(0, Math.trunc(input.daysOverdue));
  const chargeable = chargeableLateDays(input.daysOverdue, input.terms.graceDays);
  const gracia = totalDays - chargeable;
  let numerador = input.overdueBalanceMinor * BigInt(chargeable);
  for (const pago of input.schedulePayments ?? []) {
    if (pago.amountMinor <= 0n) continue;
    const dia = Math.min(Math.trunc(pago.daysAfterDue), totalDays);
    const dias = Math.max(dia - gracia, 0);
    numerador += pago.amountMinor * BigInt(dias);
  }
  return numerador;
}

export function lateFeeBreakdown(input: LateFeeInput): LateFeeBreakdown {
  const paidMinor = input.paidMinor ?? 0n;
  const waivedMinor = input.waivedMinor ?? 0n;
  const chargeableDays = chargeableLateDays(
    input.daysOverdue, input.terms.graceDays
  );

  if (chargeableDays <= 0 || input.overdueBalanceMinor <= 0n) {
    return {
      chargeableDays,
      accruedMinor: 0n,
      waivedMinor,
      paidMinor,
      outstandingMinor: 0n
    };
  }

  const modo = input.terms.mode ?? 'FLAT';
  let accruedMinor: bigint;
  if (modo === 'DAILY') {
    /*
     * Tasa anual prorrateada: Σ (saldo del día × tasa) / año, redondeado
     * **una sola vez** al final.
     *
     * Calcular primero el importe anual y redondearlo antes de multiplicar
     * por los días arrastra hasta medio centavo a cada paso. Sobre un año de
     * atraso eso se sale un centavo y las pantallas dejan de coincidir con lo
     * que el cobro aplica.
     *
     * El saldo es el de cada día, por tramos: hasta el día en que entró un
     * pago corre el saldo anterior, y desde el siguiente corre el que quedó.
     * Sin pagos todo es un solo tramo y la cuenta es saldo × tasa × días.
     */
    const divisor = DIVISOR[input.terms.dayCount ?? 'ACTUAL_365'];
    const escalado = BigInt(Math.round(Number(input.terms.percent) * 10_000));
    const numerador = balanceDaysNumerator(input) * escalado;
    const denominador = 1_000_000n * divisor;
    accruedMinor = (numerador + denominador / 2n) / denominador;
  } else {
    accruedMinor = percentOfMinor(input.overdueBalanceMinor, input.terms.percent);
  }

  if (input.isOldestOverdue) {
    accruedMinor += moneyToMinor(input.terms.fixedPenalty ?? 0);
  }

  const pendiente = accruedMinor - waivedMinor - paidMinor;
  return {
    chargeableDays,
    accruedMinor,
    waivedMinor,
    paidMinor,
    outstandingMinor: pendiente > 0n ? pendiente : 0n
  };
}

/**
 * Cuánto sumará la mora mañana si la cuota sigue igual de vencida.
 *
 * Se obtiene restando lo devengado de hoy a lo devengado de un día más, en vez
 * de repetir la fórmula: así respeta el modo, la gracia y la base de días sin
 * poder desviarse de lo que se cobra. En modo FLAT devuelve cero —la
 * penalidad es única, no crece— y también devuelve cero mientras la gracia no
 * se haya agotado.
 *
 * No es una cifra que se cobre: es la que hace entendible la de hoy. Sin ella,
 * condonar la mora entera y encontrarla otra vez al día siguiente parece un
 * fallo del sistema en vez de una cuota que sigue vencida.
 */
export function dailyLateFeeAccrualMinor(input: LateFeeInput): bigint {
  const hoy = lateFeeBreakdown(input).accruedMinor;
  const manana = lateFeeBreakdown({
    ...input, daysOverdue: input.daysOverdue + 1
  }).accruedMinor;
  const diferencia = manana - hoy;
  return diferencia > 0n ? diferencia : 0n;
}

/** Solo lo que queda por cobrar, que es lo que necesita el reparto del pago. */
export function outstandingLateFeeMinor(input: LateFeeInput): bigint {
  return lateFeeBreakdown(input).outstandingMinor;
}
