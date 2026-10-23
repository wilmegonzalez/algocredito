import { createHash } from 'node:crypto';
import { moneyToMinor, minorToMoneyText, type MoneyInput } from '../../shared/money.js';
import {
  allocateInstallmentPayment,
  type AllocatableInstallment
} from './payment-allocation.js';

/**
 * Intención financiera confirmada de un cobro (cierre 2H, hallazgo 2H-01).
 *
 * El cajero confirma un cobro sobre lo que vio: el préstamo, la modalidad, el
 * importe y cómo se iba a repartir. Si entre esa revisión y el registro otro
 * cobro cambia el préstamo —un débito automático que pagó la cuota, otro cajero,
 * una anulación o un cambio de día que hace crecer la mora—, el mismo importe se
 * repartiría de otra forma (por ejemplo, como adelanto de la cuota siguiente).
 * Eso ya no es lo que se autorizó.
 *
 * La huella resume lo que decide ese reparto, calculado por el servidor con la
 * función canónica del cobro (`allocateInstallmentPayment`): préstamo, modalidad,
 * importe, fecha operativa, saldo exigible (mora incluida) y el reparto línea por
 * línea; en un abono a capital, el estado de las cuotas pendientes sobre el que se
 * reprograma. La previsualización la entrega; el registro la vuelve a calcular con
 * el préstamo y sus cuotas bloqueados y, si no coincide, rechaza con 409 sin
 * escribir nada. El navegador solo la devuelve: nunca la calcula.
 *
 * No cambia el reparto, la mora ni la contabilidad: solo decide si el cobro que se
 * va a escribir es el mismo que se confirmó.
 */

export interface PaymentIntentInput {
  loanId: string;
  paymentType: 'INSTALLMENT' | 'PRINCIPAL';
  paymentMinor: bigint;
  operationalDate: string;
  /** Saldo exigible del préstamo: calendario pendiente más mora viva. */
  outstandingMinor: bigint;
  /** Cuotas pendientes (o con mora viva), en orden, con su mora ya anotada. */
  pending: ReadonlyArray<AllocatableInstallment & { status: string }>;
}

/** Una línea del reparto previsto, legible: qué cuota recibe cuánto y cómo queda. */
export interface PaymentIntentTarget {
  installmentNumber: number;
  amount: string;
  newStatus: 'PAID' | 'PARTIAL';
}

export interface PaymentIntent {
  token: string;
  /** Cuotas a las que va el cobro (vacío en un abono a capital, que reprograma). */
  targets: PaymentIntentTarget[];
}

export const PAYMENT_INTENT_PATTERN = /^[0-9a-f]{64}$/;

function money(value: MoneyInput) {
  return minorToMoneyText(moneyToMinor(value));
}

export function paymentIntent(input: PaymentIntentInput): PaymentIntent {
  const allocation = input.paymentType === 'INSTALLMENT'
    ? allocateInstallmentPayment(input.paymentMinor, input.pending)
    : null;
  const state = input.paymentType === 'INSTALLMENT'
    ? {
        lines: allocation!.lines.map((line) => [
          line.installment.id, line.installment.installmentNumber, minorToMoneyText(line.amountMinor),
          minorToMoneyText(line.principalMinor), minorToMoneyText(line.interestMinor),
          minorToMoneyText(line.chargesMinor), minorToMoneyText(line.lateFeeMinor), line.newStatus
        ]),
        unapplied: minorToMoneyText(allocation!.unappliedMinor)
      }
    : {
        // El abono reprograma sobre estas cuotas: si cambian, cambia el resultado.
        pending: input.pending.map((item) => [
          item.id, item.installmentNumber, String(item.dueDate).slice(0, 10), money(item.principalAmount),
          money(item.interestAmount), money(item.totalAmount), money(item.paidAmount), item.status,
          minorToMoneyText(item.lateFeeDueMinor ?? 0n)
        ])
      };
  const canonical = JSON.stringify([
    'PAYMENT_INTENT_V1', input.loanId, input.paymentType, minorToMoneyText(input.paymentMinor),
    input.operationalDate, minorToMoneyText(input.outstandingMinor), state
  ]);
  return {
    token: createHash('sha256').update(canonical).digest('hex'),
    targets: allocation
      ? allocation.lines.map((line) => ({
          installmentNumber: line.installment.installmentNumber,
          amount: minorToMoneyText(line.amountMinor),
          newStatus: line.newStatus
        }))
      : []
  };
}
