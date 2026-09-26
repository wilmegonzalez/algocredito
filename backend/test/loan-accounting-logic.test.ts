import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_LOAN_ACCOUNTING_POLICY,
  accruedInterestByInstallment,
  daysPastDue,
  effectiveInterestFraction,
  feeReceivableTarget,
  fractionOf,
  interestReceivableTarget,
  percentOfMinor,
  provisionRate,
  splitByWeights,
  type ScheduleInstallment
} from '../src/modules/accounting/loan-accounting.logic.js';

const cuota = (n: number, due: string, interest: bigint, extra: Partial<ScheduleInstallment> = {}): ScheduleInstallment => ({
  installmentNumber: n, dueDate: due, principalMinor: 100_000n, interestMinor: interest,
  totalMinor: 100_000n + interest, interestPaidMinor: 0n, chargesPaidMinor: 0n, ...extra
});

test('devengo al vencimiento: la cuota se reconoce entera el día que vence', () => {
  const schedule = [cuota(1, '2026-02-01', 3_000n), cuota(2, '2026-03-01', 2_000n)];
  assert.deepEqual(
    accruedInterestByInstallment({ installments: schedule, startDate: '2026-01-01', asOf: '2026-02-01', method: 'DUE_DATE' }),
    [3_000n, 0n]
  );
  assert.equal(interestReceivableTarget({ installments: schedule, startDate: '2026-01-01', asOf: '2026-01-31', method: 'DUE_DATE' }), 0n);
});

test('devengo diario: por días dentro del período de la cuota, nunca más que su interés', () => {
  const schedule = [cuota(1, '2026-01-31', 3_000n), cuota(2, '2026-03-02', 3_000n)];
  // 15 de 30 días del primer período: la mitad.
  assert.deepEqual(
    accruedInterestByInstallment({ installments: schedule, startDate: '2026-01-01', asOf: '2026-01-16', method: 'DAILY' }),
    [1_500n, 0n]
  );
  // Vencida la primera, la segunda corre desde su vencimiento.
  assert.deepEqual(
    accruedInterestByInstallment({ installments: schedule, startDate: '2026-01-01', asOf: '2026-02-15', method: 'DAILY' }),
    [3_000n, 1_500n]
  );
  // Lo cobrado de una cuota no vuelve a reconocerse; un cobro adelantado no deja saldo negativo.
  const paid = [cuota(1, '2026-01-31', 3_000n, { interestPaidMinor: 3_000n }), cuota(2, '2026-03-02', 3_000n, { interestPaidMinor: 3_000n })];
  assert.equal(interestReceivableTarget({ installments: paid, startDate: '2026-01-01', asOf: '2026-02-15', method: 'DAILY' }), 0n);
});

test('cargos por cobrar: lo que la cuota lleva sobre capital e interés, menos lo cobrado', () => {
  const schedule = [cuota(1, '2026-02-01', 1_000n, { totalMinor: 100_000n + 1_000n + 40_000n, chargesPaidMinor: 15_000n })];
  assert.equal(feeReceivableTarget(schedule), 25_000n);
});

test('reparto por pesos: al centavo y exacto, también en negativo', () => {
  const parts = splitByWeights(10_001n, [{ key: 'A', weight: 1n }, { key: 'B', weight: 1n }, { key: 'C', weight: 1n }]);
  assert.equal([...parts.values()].reduce((a, b) => a + b, 0n), 10_001n);
  const negative = splitByWeights(-400n, [{ key: 'D', weight: 300n }, { key: 'P', weight: 100n }]);
  assert.deepEqual(Object.fromEntries(negative), { D: -300n, P: -100n });
  assert.equal(splitByWeights(100n, []).size, 0);
});

test('interés efectivo: fracción monótona entre 0 y 1, entera al último flujo', () => {
  const flows = [
    { dueDate: '2026-02-01', amountMinor: 280_000n }, { dueDate: '2026-03-01', amountMinor: 260_000n },
    { dueDate: '2026-04-01', amountMinor: 255_000n }, { dueDate: '2026-05-01', amountMinor: 252_000n }
  ];
  const at = (asOf: string) => effectiveInterestFraction({ principalMinor: 1_000_000n, startDate: '2026-01-01', asOf, flows });
  const points = ['2026-01-01', '2026-01-15', '2026-02-01', '2026-03-10', '2026-04-20', '2026-05-01'].map(at);
  assert.equal(points[0], 0);
  assert.equal(points.at(-1), 1);
  for (let i = 1; i < points.length; i += 1) assert.ok(points[i]! >= points[i - 1]!, 'no retrocede');
  // Más peso al principio: la cartera es mayor en los primeros períodos.
  assert.ok(points[2]! > 0.25);
  assert.equal(fractionOf(30_000n, 1), 30_000n);
  assert.equal(fractionOf(30_000n, 0.5), 15_000n);
});

test('provisión: el tramo más alto alcanzado, sin tramos por defecto', () => {
  const buckets = [{ minDaysPastDue: 0, ratePercent: '1' }, { minDaysPastDue: 30, ratePercent: '25.5' }];
  assert.equal(provisionRate(buckets, 10), '1');
  assert.equal(provisionRate(buckets, 45), '25.5');
  assert.equal(provisionRate([], 400), '0', 'sin política no hay tasa: nada se impone');
  assert.equal(percentOfMinor(1_000_000n, '25.5'), 255_000n);
  assert.equal(percentOfMinor(333n, '33.3333'), 111n);
});

test('días de atraso desde la cuota impaga más antigua', () => {
  const rows = [
    { dueDate: '2026-01-10', totalMinor: 100n, paidMinor: 100n },
    { dueDate: '2026-02-10', totalMinor: 100n, paidMinor: 40n },
    { dueDate: '2026-03-10', totalMinor: 100n, paidMinor: 0n }
  ];
  assert.equal(daysPastDue(rows, '2026-03-12'), 30);
  assert.equal(daysPastDue(rows, '2026-02-10'), 0);
});

test('la política por defecto no suspende ni impone días regulatorios', () => {
  assert.equal(DEFAULT_LOAN_ACCOUNTING_POLICY.accrualSuspensionDays, null);
  assert.equal(DEFAULT_LOAN_ACCOUNTING_POLICY.recognitionBasis, 'ACCRUAL');
  assert.equal(DEFAULT_LOAN_ACCOUNTING_POLICY.feeTreatments.ORIGINATION_FEE, 'EFFECTIVE_INTEREST');
  assert.equal(DEFAULT_LOAN_ACCOUNTING_POLICY.feeTreatments.INSURANCE, 'PASS_THROUGH');
});
