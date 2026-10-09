import type { PaymentDueContext } from '../models/payments.models';

/**
 * Cuánto cobrar en un pago de cuotas.
 *
 * No es un tipo de pago nuevo: es cómo se elige el monto del pago ordinario.
 * Completar las N cuotas exigibles más antiguas cuesta lo que el servidor
 * informa en `cumulativeSettlementAmount` (saldo y mora de cada una, en el
 * orden en que el cobro las aplica). Aquí no se suma ni se reparte dinero:
 * solo se elige una de esas cifras o se deja el monto libre. La
 * previsualización del servidor confirma después lo que de verdad completa.
 */
export type InstallmentSelection =
  | { kind: 'INSTALLMENTS'; count: number }
  | { kind: 'CUSTOM' };

type DueInstallments = Pick<PaymentDueContext, 'installments'> | null;

/**
 * Cuántas cuotas exigibles se pueden completar desde este formulario.
 *
 * Sin el importe acumulado del servidor no se ofrece ninguna: la pantalla no
 * suma dinero para suplirlo y el cobro queda como monto libre.
 */
export function selectableInstallmentCount(due: DueInstallments): number {
  const installments = due?.installments ?? [];
  return installments.every((item) => Number.isFinite(item.cumulativeSettlementAmount ?? Number.NaN))
    ? installments.length
    : 0;
}

/**
 * Selección inicial: la cuota más antigua.
 *
 * Proponer de entrada todo lo vencido empujaba a cobrar más de lo que el
 * cliente traía. Ponerse al día sigue a un clic.
 */
export function defaultInstallmentSelection(due: DueInstallments): InstallmentSelection {
  return selectableInstallmentCount(due) > 0
    ? { kind: 'INSTALLMENTS', count: 1 }
    : { kind: 'CUSTOM' };
}

/** El monto del servidor para completar la selección; null si es libre. */
export function amountForSelection(
  due: DueInstallments,
  selection: InstallmentSelection
): number | null {
  if (selection.kind !== 'INSTALLMENTS') return null;
  if (selection.count < 1 || selection.count > selectableInstallmentCount(due)) return null;
  return due!.installments[selection.count - 1]!.cumulativeSettlementAmount ?? null;
}

const cents = (value: number) => Math.round(value * 100);

/**
 * La selección que corresponde a un monto escrito a mano.
 *
 * Si coincide al centavo con el importe de N cuotas, es esa selección; si no,
 * es un monto libre. Así un importe sugerido que se edita deja de presentarse
 * como «cuota completa».
 */
export function selectionForAmount(
  due: DueInstallments,
  amount: number | null
): InstallmentSelection {
  if (amount === null || !Number.isFinite(amount)) return { kind: 'CUSTOM' };
  if (selectableInstallmentCount(due) === 0) return { kind: 'CUSTOM' };
  const index = (due?.installments ?? []).findIndex(
    (item) => cents(item.cumulativeSettlementAmount ?? Number.NaN) === cents(amount)
  );
  return index >= 0 ? { kind: 'INSTALLMENTS', count: index + 1 } : { kind: 'CUSTOM' };
}

/** Cuotas que la selección promete completar; null si el monto es libre. */
export function expectedSettledInstallments(selection: InstallmentSelection): number | null {
  return selection.kind === 'INSTALLMENTS' ? selection.count : null;
}
