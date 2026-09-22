import { roundMoney } from '../../shared/money.js';

/**
 * Qué cuotas toca un cambio de tasa, y cuándo hay que negarse.
 *
 * Vive aparte del servicio porque es la parte que decide, y decidir sobre
 * dinero ajeno merece poder probarse sin levantar una base de datos. El
 * servicio se queda con lo que no se puede probar así: bloquear la fila,
 * escribir el calendario nuevo y dejar el rastro.
 */

export type CuotaVigente = {
  id: string;
  installmentNumber: number;
  /** ISO corto, YYYY-MM-DD. */
  dueDate: string;
  principalAmount: number;
  interestAmount: number;
  totalAmount: number;
  paidAmount: number;
};

export type PlanDeCambio =
  | {
      ok: true;
      /** Anteriores a la vigencia: no se tocan. */
      kept: CuotaVigente[];
      /** Desde la vigencia: se desactivan y se regeneran. */
      replaced: CuotaVigente[];
      /** Capital que quedaba por amortizar desde la vigencia. */
      outstandingPrincipal: number;
      /** Número con el que arranca el tramo regenerado. */
      firstInstallmentNumber: number;
      firstDueDate: string;
    }
  | { ok: false; error: 'EFFECTIVE_DATE_IN_PAST' }
  | { ok: false; error: 'NOTHING_TO_RECALCULATE' }
  | { ok: false; error: 'INSTALLMENT_ALREADY_PAID'; installmentNumber: number }
  | { ok: false; error: 'SAME_RATE' };

/** Céntesimas de punto: 20.0000 y 20 son la misma tasa. */
function mismaTasa(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.00005;
}

export function planRateChange(input: {
  installments: readonly CuotaVigente[];
  effectiveFrom: string;
  operationalDate: string;
  currentRate: number;
  newRate: number;
}): PlanDeCambio {
  if (mismaTasa(input.currentRate, input.newRate)) {
    return { ok: false, error: 'SAME_RATE' };
  }
  /*
   * Una vigencia anterior a hoy convertiría esto en un recálculo retroactivo:
   * alteraría cuotas ya comunicadas al cliente, y quizá ya cobradas.
   */
  if (input.effectiveFrom < input.operationalDate) {
    return { ok: false, error: 'EFFECTIVE_DATE_IN_PAST' };
  }

  const ordenadas = [...input.installments]
    .sort((a, b) => a.installmentNumber - b.installmentNumber);
  const kept = ordenadas.filter((cuota) => cuota.dueDate < input.effectiveFrom);
  const replaced = ordenadas.filter((cuota) => cuota.dueDate >= input.effectiveFrom);

  if (replaced.length === 0) {
    return { ok: false, error: 'NOTHING_TO_RECALCULATE' };
  }
  /*
   * Una cuota futura con algo cobrado ya no es solo futura: alguien pagó por
   * adelantado contra un importe concreto. Reemplazarla dejaría ese pago
   * aplicado a una cuota que dejó de existir.
   */
  const yaCobrada = replaced.find((cuota) => Number(cuota.paidAmount) > 0);
  if (yaCobrada) {
    return {
      ok: false,
      error: 'INSTALLMENT_ALREADY_PAID',
      installmentNumber: yaCobrada.installmentNumber
    };
  }

  return {
    ok: true,
    kept,
    replaced,
    // El capital pendiente según el calendario en vigor. No se toma del saldo
    // total porque ese arrastra intereses de cuotas anteriores, que no se
    // recalculan.
    outstandingPrincipal: roundMoney(
      replaced.reduce((suma, cuota) => suma + Number(cuota.principalAmount), 0)
    ),
    firstInstallmentNumber: replaced[0]!.installmentNumber,
    firstDueDate: replaced[0]!.dueDate
  };
}
