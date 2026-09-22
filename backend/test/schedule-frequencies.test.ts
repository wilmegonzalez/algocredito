import assert from 'node:assert/strict';
import test from 'node:test';
import { generateSchedule, type PaymentFrequency } from '../src/modules/loans/amortization.service.js';
import { addCalendarPeriod } from '../src/shared/date-time.js';
import { daysBetween, lateFeeBreakdown } from '../src/modules/loans/late-fee.js';
import { annotateLateFees, lateFeeTermsFromLoan } from '../src/modules/loans/late-fee.repository.js';
import { moneyToMinor } from '../src/shared/money.js';

/**
 * Las tres frecuencias del dominio (WEEKLY, BIWEEKLY, MONTHLY) y sus reglas
 * de calendario, tal como las aplica el generador de cuotas, y la prueba de
 * que la mora no sabe de frecuencias: solo cuenta días naturales entre el
 * vencimiento real y la fecha operativa.
 */
const FREQUENCIES: PaymentFrequency[] = ['WEEKLY', 'BIWEEKLY', 'MONTHLY'];

function dueDates(frequency: PaymentFrequency, firstPaymentDate: string, installments = 6): string[] {
  return generateSchedule({ principal: 6000, annualRate: 24, installments, frequency, firstPaymentDate })
    .map((item) => item.dueDate);
}

test('WEEKLY y BIWEEKLY son días exactos (7 y 14), también cruzando mes y año', () => {
  assert.deepEqual(dueDates('WEEKLY', '2026-12-24', 3), ['2026-12-24', '2026-12-31', '2027-01-07']);
  assert.deepEqual(dueDates('BIWEEKLY', '2026-02-20', 3), ['2026-02-20', '2026-03-06', '2026-03-20']);
  // Quincenal no es «15 y 30»: son 14 días, y en febrero eso se nota.
  assert.deepEqual(dueDates('BIWEEKLY', '2026-01-31', 3), ['2026-01-31', '2026-02-14', '2026-02-28']);
  for (const frequency of ['WEEKLY', 'BIWEEKLY'] as const) {
    const dates = dueDates(frequency, '2027-12-15', 8);
    for (let i = 1; i < dates.length; i += 1) {
      assert.equal(daysBetween(dates[i - 1]!, dates[i]!), frequency === 'WEEKLY' ? 7 : 14);
    }
  }
});

test('MONTHLY es el mismo día del mes siguiente, recortado al último día; nunca 30 días', () => {
  // Fin de mes y febrero, con y sin bisiesto: la regla documentada es recortar
  // al último día y seguir desde ahí (2026-02-28 → 2026-03-28).
  assert.deepEqual(dueDates('MONTHLY', '2026-01-31', 4), ['2026-01-31', '2026-02-28', '2026-03-28', '2026-04-28']);
  assert.deepEqual(dueDates('MONTHLY', '2028-01-31', 3), ['2028-01-31', '2028-02-29', '2028-03-29']);
  assert.deepEqual(dueDates('MONTHLY', '2026-03-31', 3), ['2026-03-31', '2026-04-30', '2026-05-30']);
  assert.deepEqual(dueDates('MONTHLY', '2026-12-15', 3), ['2026-12-15', '2027-01-15', '2027-02-15']);
  // Meses de 31, 28, 31 y 30 días: los períodos no miden 30.
  const dates = dueDates('MONTHLY', '2026-01-15', 5);
  assert.deepEqual(
    dates.slice(1).map((date, i) => daysBetween(dates[i]!, date)),
    [31, 28, 31, 30]
  );
  assert.equal(addCalendarPeriod('2027-02-28', 'MONTHLY'), '2027-03-28');
});

test('la mora cuenta días naturales desde el vencimiento real, sea cual sea la frecuencia', () => {
  const terms = lateFeeTermsFromLoan({
    productSnapshot: { lateFeeMode: 'DAILY', lateFeePercent: 36, gracePeriodDays: 0, fixedPenalty: 0 },
    interestRateDayCount: 'ACTUAL_365'
  });
  // Cuota mensual vencida el 31 de enero, fecha operativa 1 de marzo: 29 días
  // (febrero de 2026), no 30 ni «un mes».
  assert.equal(daysBetween('2026-01-31', '2026-03-01'), 29);
  assert.equal(daysBetween('2028-01-31', '2028-03-01'), 30, 'bisiesto: un día más');
  const cuota = { id: 'm', installmentNumber: 1, dueDate: '2026-01-31', totalAmount: '1100.00', paidAmount: '0.00' };
  const [marzo] = annotateLateFees([cuota], { terms, operationalDate: '2026-03-01', settled: new Map() });
  assert.equal(marzo!.lateFeeDueMinor, (110000n * 360000n * 29n + 182_500_000n) / 365_000_000n);
  // La misma cuota con la misma antigüedad devenga lo mismo en cualquier frecuencia:
  // el motor no recibe la frecuencia, solo días.
  for (const frequency of FREQUENCIES) {
    const dates = dueDates(frequency, '2026-06-01', 2);
    const operationalDate = dates[1]!;
    const dias = daysBetween(dates[0]!, operationalDate);
    const [primera] = annotateLateFees(
      [{ ...cuota, dueDate: dates[0]! }], { terms, operationalDate, settled: new Map() }
    );
    assert.equal(primera!.lateFeeDueMinor, lateFeeBreakdown({
      terms, overdueBalanceMinor: moneyToMinor('1100.00'), daysOverdue: dias, isOldestOverdue: true
    }).accruedMinor, frequency);
    assert.equal(dias, frequency === 'WEEKLY' ? 7 : frequency === 'BIWEEKLY' ? 14 : 30, `${frequency}: junio tiene 30 días`);
  }
});
