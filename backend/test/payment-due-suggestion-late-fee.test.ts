import assert from 'node:assert/strict';
import test from 'node:test';
import { duePaymentSuggestion } from '../src/modules/payments/payment-policy.service.js';
import { allocateInstallmentPayment } from '../src/modules/payments/payment-allocation.js';
import { moneyToMinor } from '../src/shared/money.js';

/*
 * Poner al día una cuota vencida cuesta saldo + mora.
 *
 * El reparto cobra la mora antes que nada y sin tocar el saldo de la cuota:
 * es una penalidad sobre ella, no una parte de ella. Por eso proponer solo el
 * saldo deja la cuota corta exactamente en la mora, y reaparece como un resto
 * de céntimos en la misma cuota.
 */
const HOY = '2026-09-02';

function cuota(extra: Partial<{
  id: string; installmentNumber: number; dueDate: string; status: string;
  totalAmount: number; paidAmount: number; interestAmount: number;
  chargesAmount: number; lateFeeDueMinor: bigint;
}> = {}) {
  return {
    id: extra.id ?? 'i1',
    installmentNumber: extra.installmentNumber ?? 1,
    dueDate: extra.dueDate ?? '2026-08-31',
    status: extra.status ?? 'PENDING',
    totalAmount: extra.totalAmount ?? 1531.32,
    paidAmount: extra.paidAmount ?? 0,
    interestAmount: extra.interestAmount ?? 55.38,
    chargesAmount: extra.chargesAmount ?? 0,
    lateFeeDueMinor: extra.lateFeeDueMinor ?? 0n
  };
}

test('1. cuota sin mora: se propone exactamente la cuota', () => {
  const s = duePaymentSuggestion(
    [cuota({ dueDate: '2026-09-07', lateFeeDueMinor: 0n })], HOY
  );
  assert.equal(s.kind, 'UPCOMING');
  assert.equal(s.amount, 1531.32);
  assert.equal(s.breakdown.lateFeeAmount, 0);
  assert.equal(s.breakdown.installmentsAmount, 1531.32);
});

test('2. cuota vencida con mora: el importe la incluye', () => {
  const s = duePaymentSuggestion([cuota({ lateFeeDueMinor: 453n })], HOY);
  assert.equal(s.kind, 'OVERDUE');
  assert.equal(s.breakdown.installmentsAmount, 1531.32);
  assert.equal(s.breakdown.lateFeeAmount, 4.53);
  assert.equal(s.amount, 1535.85, 'saldo + mora, que es lo que la deja al día');
});

/** La misma cuota, con los campos que el repartidor necesita además. */
function repartible(c: ReturnType<typeof cuota>) {
  return {
    ...c,
    principalAmount: Number(
      (c.totalAmount - c.interestAmount - c.chargesAmount).toFixed(2)
    ),
    chargesAmount: c.chargesAmount
  };
}

test('3. pagar el importe propuesto deja la cuota SALDADA, sin resto', () => {
  const c = cuota({ lateFeeDueMinor: 453n });
  const s = duePaymentSuggestion([c], HOY);
  const reparto = allocateInstallmentPayment(
    moneyToMinor(s.amount!), [repartible(c)]
  );
  assert.equal(reparto.totals.lateFeeMinor, 453n);
  assert.equal(reparto.lines[0]!.newStatus, 'PAID');
  assert.equal(reparto.unappliedMinor, 0n, 'no sobra ni falta nada');
});

test('3b. pagar solo el saldo deja el resto exacto de la mora — el fallo original', () => {
  const c = cuota({ lateFeeDueMinor: 453n });
  const reparto = allocateInstallmentPayment(moneyToMinor(1531.32), [repartible(c)]);
  assert.equal(reparto.lines[0]!.newStatus, 'PARTIAL');
  const restante = moneyToMinor(c.totalAmount) - reparto.lines[0]!.newPaidMinor;
  assert.equal(restante, 453n, 'queda pendiente justo lo que se fue en mora');
});

test('4. pago parcial: no completa la cuota y se sabe cuánto falta', () => {
  const c = cuota({ lateFeeDueMinor: 453n });
  const s = duePaymentSuggestion([c], HOY);
  const reparto = allocateInstallmentPayment(moneyToMinor(500), [repartible(c)]);
  assert.equal(reparto.lines[0]!.newStatus, 'PARTIAL');
  const faltaMinor = moneyToMinor(s.amount!) - moneyToMinor(500);
  assert.equal(faltaMinor, 103585n, 'lo que sigue haciendo falta para ponerla al día');
});

test('5. varias cuotas vencidas: se suman todas con su propia mora', () => {
  const s = duePaymentSuggestion([
    cuota({ id: 'i1', installmentNumber: 1, dueDate: '2026-08-24', lateFeeDueMinor: 900n }),
    cuota({ id: 'i2', installmentNumber: 2, dueDate: '2026-08-31', lateFeeDueMinor: 453n }),
    cuota({ id: 'i3', installmentNumber: 3, dueDate: '2026-09-14', lateFeeDueMinor: 0n })
  ], HOY);
  assert.equal(s.installments.length, 2, 'la futura no entra');
  assert.equal(s.breakdown.installmentsAmount, 3062.64);
  assert.equal(s.breakdown.lateFeeAmount, 13.53);
  assert.equal(s.amount, 3076.17);
});

test('6. la mora crece con la fecha operativa y el importe la sigue', () => {
  const dosDias = duePaymentSuggestion([cuota({ lateFeeDueMinor: 453n })], HOY);
  const nueveDias = duePaymentSuggestion(
    [cuota({ lateFeeDueMinor: 2039n })], '2026-09-09'
  );
  assert.ok(nueveDias.amount! > dosDias.amount!);
  assert.equal(nueveDias.amount, 1551.71);
  assert.equal(dosDias.breakdown.installmentsAmount,
    nueveDias.breakdown.installmentsAmount,
    'el saldo de la cuota no cambia: lo que crece es la mora');
});

test('una cuota saldada que aún debe mora sigue siendo cobrable', () => {
  const s = duePaymentSuggestion([
    cuota({ totalAmount: 1531.32, paidAmount: 1531.32, status: 'PAID', lateFeeDueMinor: 453n })
  ], HOY);
  assert.equal(s.breakdown.installmentsAmount, 0);
  assert.equal(s.amount, 4.53, 'la mora se devengó y no desaparece al cubrir el principal');
});

test('los cargos pendientes se nombran sin sumarse dos veces', () => {
  const s = duePaymentSuggestion([
    cuota({ chargesAmount: 120, interestAmount: 55.38, lateFeeDueMinor: 0n })
  ], HOY);
  // Los cargos ya viven dentro del total de la cuota.
  assert.equal(s.breakdown.installmentsAmount, 1531.32);
  assert.equal(s.breakdown.chargesAmount, 120);
  assert.equal(s.amount, 1531.32);
});
