import { moneyToMinor, type MoneyInput } from '../../shared/money.js';

/**
 * Distribución de un pago entre las cuotas pendientes.
 *
 * Esta es **la** regla de aplicación del producto, extraída del registro
 * de pagos sin cambiar una sola operación. Existe para que la
 * previsualización y el cobro real usen literalmente el mismo cálculo: si
 * el resumen previo dijera una cosa y el cobro hiciera otra, el resumen
 * sería peor que no tenerlo.
 *
 * Todo se calcula en la unidad mínima de la moneda (`bigint`), nunca en
 * punto flotante: los centavos de un cobro no admiten redondeos de coma
 * flotante.
 *
 * Orden de aplicación dentro de cada cuota, de la más antigua a la más
 * nueva: primero **mora**, luego **interés**, luego **cargos**, y lo que
 * reste a **capital**.
 *
 * La mora va delante para que se liquide y deje de crecer. Es lo que hace que
 * un cliente que paga poco no acumule penalidad sobre penalidad, aunque a
 * cambio su capital baje más despacio.
 *
 * La mora **no forma parte del total de la cuota**. Se devenga por fuera, a
 * partir de los días de atraso, así que no puede sumarse a `paid_amount`: si
 * lo hiciera, una cuota con mucha mora se marcaría como pagada sin haber
 * cubierto su capital.
 */

export interface AllocatableInstallment {
  id: string;
  installmentNumber: number;
  dueDate: string | Date;
  totalAmount: MoneyInput;
  paidAmount: MoneyInput;
  principalAmount: MoneyInput;
  interestAmount: MoneyInput;
  /**
   * Mora pendiente de esta cuota, ya descontado lo cobrado y lo perdonado.
   *
   * La calcula quien lee las cuotas, no este módulo: depende de la fecha
   * operativa y de las condiciones del producto, y mezclarlo aquí ataría el
   * reparto a un calendario.
   */
  lateFeeDueMinor?: bigint;
}

/** Lo que le toca a una cuota concreta. */
export interface InstallmentAllocationLine {
  installment: AllocatableInstallment;
  /** Total aplicado a esta cuota, mora incluida. */
  amountMinor: bigint;
  principalMinor: bigint;
  interestMinor: bigint;
  chargesMinor: bigint;
  lateFeeMinor: bigint;
  /** Pagado acumulado de la cuota después de aplicar este pago. */
  newPaidMinor: bigint;
  newStatus: 'PAID' | 'PARTIAL';
}

export interface PaymentAllocation {
  lines: InstallmentAllocationLine[];
  totals: {
    capitalMinor: bigint;
    interestMinor: bigint;
    chargesMinor: bigint;
    lateFeeMinor: bigint;
    otherMinor: bigint;
  };
  /**
   * Lo que sobra tras cubrir todas las cuotas pendientes. Distinto de cero
   * significa que el pago excede lo adeudado.
   */
  unappliedMinor: bigint;
}

/**
 * Reparte `paymentMinor` entre las cuotas pendientes, en orden.
 *
 * No toca la base de datos ni depende de ella: recibe las cuotas ya leídas
 * y devuelve qué habría que escribir. El registro de pagos aplica el
 * resultado; la previsualización solo lo muestra.
 */
export function allocateInstallmentPayment(
  paymentMinor: bigint,
  pendingInstallments: readonly AllocatableInstallment[]
): PaymentAllocation {
  const lines: InstallmentAllocationLine[] = [];
  const totals = {
    capitalMinor: 0n,
    interestMinor: 0n,
    chargesMinor: 0n,
    lateFeeMinor: 0n,
    otherMinor: 0n
  };

  let remainingMinor = paymentMinor;
  for (const installment of pendingInstallments) {
    if (remainingMinor <= 0n) break;

    const totalMinor = moneyToMinor(installment.totalAmount);
    const paidInstallmentMinor = moneyToMinor(installment.paidAmount);
    const installmentBalanceMinor = totalMinor - paidInstallmentMinor;
    const lateFeeDueMinor = installment.lateFeeDueMinor ?? 0n;
    // Una cuota sin saldo no recibe nada.
    //
    // El registro de pagos selecciona las cuotas por `status <> 'PAID'`, no
    // por su saldo. Una cuota marcada como parcial cuyo pagado alcanzara o
    // superara su total llegaría hasta aquí con saldo cero o negativo, y sin
    // esta guarda se le asignaría un importe negativo: capital negativo en la
    // línea y, peor, dinero devuelto al remanente —`remainingMinor -=
    // negativo` lo aumenta—, de modo que el pago repartiría más de lo
    // recibido. Saltarla es lo correcto: no hay nada que cobrar en ella.
    /*
     * Una cuota saldada todavía puede deber mora: se devengó mientras estuvo
     * vencida y no desaparece porque se cubriera el principal después.
     */
    if (installmentBalanceMinor <= 0n && lateFeeDueMinor <= 0n) continue;

    // La mora se cobra antes que nada, y sale del pago sin tocar el saldo de
    // la cuota: es una penalidad sobre ella, no una parte de ella.
    const lateFeeAllocationMinor = remainingMinor < lateFeeDueMinor
      ? remainingMinor
      : (lateFeeDueMinor > 0n ? lateFeeDueMinor : 0n);
    const afterLateFeeMinor = remainingMinor - lateFeeAllocationMinor;
    if (afterLateFeeMinor <= 0n) {
      if (lateFeeAllocationMinor > 0n) {
        totals.lateFeeMinor += lateFeeAllocationMinor;
        lines.push({
          installment,
          amountMinor: lateFeeAllocationMinor,
          principalMinor: 0n,
          interestMinor: 0n,
          chargesMinor: 0n,
          lateFeeMinor: lateFeeAllocationMinor,
          newPaidMinor: paidInstallmentMinor,
          newStatus: paidInstallmentMinor >= totalMinor ? 'PAID' : 'PARTIAL'
        });
        remainingMinor -= lateFeeAllocationMinor;
      }
      break;
    }
    if (installmentBalanceMinor <= 0n) {
      // Solo había mora que cobrar en esta cuota; el resto sigue su camino.
      totals.lateFeeMinor += lateFeeAllocationMinor;
      lines.push({
        installment,
        amountMinor: lateFeeAllocationMinor,
        principalMinor: 0n,
        interestMinor: 0n,
        chargesMinor: 0n,
        lateFeeMinor: lateFeeAllocationMinor,
        newPaidMinor: paidInstallmentMinor,
        newStatus: 'PAID'
      });
      remainingMinor -= lateFeeAllocationMinor;
      continue;
    }

    const allocationMinor = afterLateFeeMinor < installmentBalanceMinor
      ? afterLateFeeMinor
      : installmentBalanceMinor;

    // Interés primero: lo pendiente de interés de esta cuota, descontando
    // lo que ya se hubiera cubierto en un pago parcial anterior.
    const interestMinor = moneyToMinor(installment.interestAmount);
    const paidInterestMinor = paidInstallmentMinor < interestMinor
      ? paidInstallmentMinor
      : interestMinor;
    const interestOutstandingMinor = interestMinor - paidInterestMinor;
    const interestAllocationMinor = allocationMinor < interestOutstandingMinor
      ? allocationMinor
      : interestOutstandingMinor;

    // Cargos: lo que la cuota lleva por encima de capital más interés.
    const calculatedChargesMinor = totalMinor
      - moneyToMinor(installment.principalAmount)
      - interestMinor;
    const scheduledChargesMinor = calculatedChargesMinor > 0n
      ? calculatedChargesMinor
      : 0n;
    const paidAfterInterestMinor = paidInstallmentMinor - paidInterestMinor;
    const paidChargesMinor = paidAfterInterestMinor > 0n
      ? (
          paidAfterInterestMinor < scheduledChargesMinor
            ? paidAfterInterestMinor
            : scheduledChargesMinor
        )
      : 0n;
    const chargesOutstandingMinor = scheduledChargesMinor - paidChargesMinor;
    const availableAfterInterestMinor = allocationMinor - interestAllocationMinor;
    const chargesAllocationMinor = availableAfterInterestMinor < chargesOutstandingMinor
      ? availableAfterInterestMinor
      : chargesOutstandingMinor;

    // Capital: lo que queda después de interés y cargos.
    const principalAllocationMinor = allocationMinor
      - interestAllocationMinor
      - chargesAllocationMinor;

    totals.interestMinor += interestAllocationMinor;
    totals.chargesMinor += chargesAllocationMinor;
    totals.capitalMinor += principalAllocationMinor;
    totals.lateFeeMinor += lateFeeAllocationMinor;

    // `paid_amount` solo cuenta lo que fue a la cuota. La mora queda fuera a
    // propósito: sumarla marcaría como pagada una cuota que no lo está.
    const newPaidMinor = paidInstallmentMinor + allocationMinor;
    lines.push({
      installment,
      amountMinor: allocationMinor + lateFeeAllocationMinor,
      principalMinor: principalAllocationMinor,
      interestMinor: interestAllocationMinor,
      chargesMinor: chargesAllocationMinor,
      lateFeeMinor: lateFeeAllocationMinor,
      newPaidMinor,
      newStatus: newPaidMinor >= totalMinor ? 'PAID' : 'PARTIAL'
    });

    remainingMinor -= allocationMinor + lateFeeAllocationMinor;
  }

  return { lines, totals, unappliedMinor: remainingMinor };
}

/**
 * Un abono a capital va íntegro a capital.
 *
 * El préstamo se reprograma después —menos cuotas o cuotas más bajas,
 * según la estrategia elegida—, pero el reparto del dinero recibido no
 * tiene ambigüedad: no cubre interés ni cargos de cuotas futuras.
 */
export function allocatePrincipalPrepayment(
  paymentMinor: bigint
): PaymentAllocation['totals'] {
  return {
    capitalMinor: paymentMinor,
    interestMinor: 0n,
    chargesMinor: 0n,
    lateFeeMinor: 0n,
    otherMinor: 0n
  };
}
