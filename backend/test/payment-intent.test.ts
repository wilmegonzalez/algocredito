import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentIntent, PAYMENT_INTENT_PATTERN, type PaymentIntentInput } from '../src/modules/payments/payment-intent.js';
import { paymentFailure } from '../src/modules/payments/payment-registration.service.js';

/** Cierre 2H (2H-01): la intención confirmada de un cobro es una huella del reparto, no del navegador. */
const cuota = (number: number, paid = '0.00', status = 'PENDING') => ({
  id: `00000000-0000-4000-8000-00000000000${number}`, installmentNumber: number, dueDate: `2026-1${number}-22`,
  totalAmount: '3000.00', paidAmount: paid, principalAmount: '3000.00', interestAmount: '0.00', status, lateFeeDueMinor: 0n
});
const base = (): PaymentIntentInput => ({
  loanId: '11111111-1111-4111-8111-111111111111', paymentType: 'INSTALLMENT', paymentMinor: 300_000n,
  operationalDate: '2026-10-22', outstandingMinor: 600_000n, pending: [cuota(1), cuota(2)]
});

test('intención: misma entrada, misma huella; reparto legible por cuota', () => {
  const first = paymentIntent(base());
  assert.match(first.token, PAYMENT_INTENT_PATTERN);
  assert.equal(paymentIntent(base()).token, first.token);
  assert.deepEqual(first.targets, [{ installmentNumber: 1, amount: '3000.00', newStatus: 'PAID' }]);
  const partial = paymentIntent({ ...base(), paymentMinor: 100_000n });
  assert.deepEqual(partial.targets, [{ installmentNumber: 1, amount: '1000.00', newStatus: 'PARTIAL' }]);
  const advance = paymentIntent({ ...base(), paymentMinor: 450_000n });
  assert.deepEqual(advance.targets.map(item => [item.installmentNumber, item.newStatus]), [[1, 'PAID'], [2, 'PARTIAL']]);
});

test('intención: cambia si otro cobro, la mora, el día, el importe o la modalidad cambian el resultado', () => {
  const reviewed = paymentIntent(base()).token;
  // El débito automático pagó la cuota 1: el mismo importe ahora iría a la cuota 2.
  const afterAutoDebit = paymentIntent({ ...base(), outstandingMinor: 300_000n, pending: [cuota(2)] });
  assert.notEqual(afterAutoDebit.token, reviewed);
  assert.deepEqual(afterAutoDebit.targets.map(item => item.installmentNumber), [2]);
  assert.notEqual(paymentIntent({ ...base(), pending: [{ ...cuota(1), lateFeeDueMinor: 500n }, cuota(2)],
    outstandingMinor: 600_500n }).token, reviewed, 'mora nueva');
  assert.notEqual(paymentIntent({ ...base(), operationalDate: '2026-10-23' }).token, reviewed, 'otro día');
  assert.notEqual(paymentIntent({ ...base(), paymentMinor: 299_999n }).token, reviewed, 'otro importe');
  assert.notEqual(paymentIntent({ ...base(), paymentType: 'PRINCIPAL' }).token, reviewed, 'otra modalidad');
  assert.notEqual(paymentIntent({ ...base(), loanId: '22222222-2222-4222-8222-222222222222' }).token, reviewed, 'otro préstamo');
});

test('intención: un abono a capital se ata al estado de las cuotas sobre el que reprograma', () => {
  const principal = { ...base(), paymentType: 'PRINCIPAL' as const, paymentMinor: 100_000n };
  const reviewed = paymentIntent(principal);
  assert.deepEqual(reviewed.targets, []);
  assert.notEqual(paymentIntent({ ...principal, pending: [cuota(1, '500.00', 'PARTIAL'), cuota(2)] }).token, reviewed.token);
});

test('intención: el 409 dice qué cambió y no se confunde con otros rechazos', () => {
  const stale = paymentFailure({ error: 'PAYMENT_INTENT_STALE',
    current: { operationalDate: '2026-10-22', balance: '3000.00', targets: [{ installmentNumber: 2, amount: '3000.00', newStatus: 'PAID' }] } });
  assert.deepEqual([stale.status, stale.code], [409, 'PAYMENT_INTENT_STALE']);
  assert.match(stale.message, /cambió/);
  assert.deepEqual((stale.details as any).current.targets[0].installmentNumber, 2);
  assert.deepEqual([paymentFailure({ error: 'PAYMENT_INTENT_REQUIRED' }).status, paymentFailure({ error: 'PAYMENT_INTENT_REQUIRED' }).code],
    [422, 'PAYMENT_INTENT_REQUIRED']);
});
