import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balanceDaysNumerator,
  dailyLateFeeAccrualMinor,
  daysBetween,
  lateFeeBreakdown,
  type LateFeeInput,
  type LateFeeTerms
} from '../src/modules/loans/late-fee.js';
import { annotateLateFees, lateFeeTermsFromLoan } from '../src/modules/loans/late-fee.repository.js';
import { allocateInstallmentPayment } from '../src/modules/payments/payment-allocation.js';
import { minorToMoneyNumber, moneyToMinor } from '../src/shared/money.js';

/**
 * El escenario semanal observado en el ambiente: préstamo de RD$ 12,000 al
 * 24 % en 8 cuotas semanales de RD$ 1,531.32, producto con mora DAILY al
 * 36 % anual (ACTUAL_365, sin gracia, sin penalidad fija), dos cuotas
 * vencidas a la fecha operativa 2026-09-20:
 *
 *   #2 vence 2026-09-07 → 13 días → RD$ 19.63, crece RD$ 1.51 por día
 *   #3 vence 2026-09-14 →  6 días → RD$  9.06, crece RD$ 1.51 por día
 *
 * Las cifras se reproducen desde la fórmula, cuota a cuota, y se comprueba
 * lo que un pago parcial hace con la base de los días siguientes.
 */
const TERMS: LateFeeTerms = lateFeeTermsFromLoan({
  productSnapshot: { lateFeeMode: 'DAILY', lateFeePercent: 36, gracePeriodDays: 0, fixedPenalty: 0 },
  interestRateDayCount: 'ACTUAL_365'
});
const OPERATIONAL_DATE = '2026-09-20';
const CUOTA = '1531.32';

const cuotas = [
  { id: 'c1', installmentNumber: 1, dueDate: '2026-08-31', principalAmount: '1475.94', interestAmount: '55.38', totalAmount: CUOTA, paidAmount: CUOTA, status: 'PAID' },
  { id: 'c2', installmentNumber: 2, dueDate: '2026-09-07', principalAmount: '1482.75', interestAmount: '48.57', totalAmount: CUOTA, paidAmount: '0.00', status: 'PENDING' },
  { id: 'c3', installmentNumber: 3, dueDate: '2026-09-14', principalAmount: '1489.59', interestAmount: '41.73', totalAmount: CUOTA, paidAmount: '0.00', status: 'PENDING' },
  { id: 'c4', installmentNumber: 4, dueDate: '2026-09-21', principalAmount: '1496.47', interestAmount: '34.85', totalAmount: CUOTA, paidAmount: '0.00', status: 'PENDING' }
];

function mora(input: Partial<LateFeeInput> & { days: number; balance?: string }) {
  return lateFeeBreakdown({
    terms: TERMS,
    overdueBalanceMinor: moneyToMinor(input.balance ?? CUOTA),
    daysOverdue: input.days,
    isOldestOverdue: false,
    paidMinor: input.paidMinor ?? 0n,
    waivedMinor: input.waivedMinor ?? 0n,
    schedulePayments: input.schedulePayments
  });
}

test('días de atraso: el día del vencimiento no devenga; desde el siguiente cuenta un día', () => {
  assert.equal(daysBetween('2026-09-07', '2026-09-20'), 13);
  assert.equal(daysBetween('2026-09-14', '2026-09-20'), 6);
  assert.equal(daysBetween('2026-09-21', '2026-09-21'), 0);
  assert.equal(daysBetween('2026-09-20', '2026-09-21'), 1);
  assert.equal(mora({ days: 0 }).accruedMinor, 0n, 'el día del vencimiento no hay mora');
  assert.equal(mora({ days: 1 }).accruedMinor, 151n, 'un día: 1,531.32 × 36 % / 365 = 1.51');
});

test('la fórmula reproduce 19.63 (13 días), 9.06 (6 días) y 1.51 por día', () => {
  // 1,531.32 × 0.36 × 13 / 365 = 19.6345… → 19.63 (un solo redondeo, al final)
  assert.equal(mora({ days: 13 }).accruedMinor, 1963n);
  // 1,531.32 × 0.36 × 6 / 365 = 9.0621… → 9.06
  assert.equal(mora({ days: 6 }).accruedMinor, 906n);
  const entrada = { terms: TERMS, overdueBalanceMinor: moneyToMinor(CUOTA), daysOverdue: 13, isOldestOverdue: false };
  assert.equal(dailyLateFeeAccrualMinor(entrada), 151n);
  assert.equal(dailyLateFeeAccrualMinor({ ...entrada, daysOverdue: 6 }), 151n);
});

test('cada cuota se calcula sola y el préstamo suma cuotas ya redondeadas: 28.69, no 28.70', () => {
  const anotadas = annotateLateFees(cuotas, { terms: TERMS, operationalDate: OPERATIONAL_DATE, settled: new Map() });
  const porCuota = Object.fromEntries(anotadas.map((c) => [c.id, c.lateFeeDueMinor]));
  assert.deepEqual(porCuota, { c1: 0n, c2: 1963n, c3: 906n, c4: 0n });
  const total = anotadas.reduce((suma, c) => suma + c.lateFeeDueMinor, 0n);
  assert.equal(total, 2869n);
  // Redondear la suma de los devengos sin redondear daría 28.70: no es la regla.
  const sinRedondear = (153132n * 360000n * 13n + 153132n * 360000n * 6n);
  const denominador = 1_000_000n * 365n;
  assert.equal((sinRedondear + denominador / 2n) / denominador, 2870n);
  assert.notEqual(total, 2870n);
  // «Mañana sumará»: 1.51 por cada cuota vencida; la que vence mañana aún no corre.
  const manana = anotadas.reduce((suma, c) => suma + c.lateFeeDailyMinor, 0n);
  assert.equal(manana, 302n);
  assert.equal(anotadas.find((c) => c.id === 'c4')!.lateFeeDailyMinor, 0n);
});

test('el reparto cobra la mora antes que la cuota, de la más antigua a la más nueva', () => {
  const anotadas = annotateLateFees(cuotas, { terms: TERMS, operationalDate: OPERATIONAL_DATE, settled: new Map() })
    .filter((c) => c.status !== 'PAID');
  // Exacto para poner al día: 3,062.64 + 28.69.
  const alDia = allocateInstallmentPayment(moneyToMinor('3091.33'), anotadas);
  assert.deepEqual(
    { ...alDia.totals, unappliedMinor: alDia.unappliedMinor },
    { capitalMinor: 297234n, interestMinor: 9030n, chargesMinor: 0n, lateFeeMinor: 2869n, otherMinor: 0n, unappliedMinor: 0n }
  );
  assert.deepEqual(alDia.lines.map((l) => [l.installment.id, l.newStatus]), [['c2', 'PAID'], ['c3', 'PAID']]);

  // Solo las cuotas: la mora sale primero y la cuota #3 queda con 28.69 pendiente.
  const soloCuotas = allocateInstallmentPayment(moneyToMinor('3062.64'), anotadas);
  assert.equal(soloCuotas.totals.lateFeeMinor, 2869n);
  const c3 = soloCuotas.lines.find((l) => l.installment.id === 'c3')!;
  assert.equal(c3.newStatus, 'PARTIAL');
  assert.equal(moneyToMinor(CUOTA) - c3.newPaidMinor, 2869n);

  // Parciales: 500 va a la #2: primero su mora, luego interés, luego capital.
  const quinientos = allocateInstallmentPayment(moneyToMinor('500.00'), anotadas);
  assert.equal(quinientos.lines.length, 1);
  assert.deepEqual(
    [quinientos.lines[0]!.lateFeeMinor, quinientos.lines[0]!.interestMinor, quinientos.lines[0]!.principalMinor],
    [1963n, 4857n, 43180n]
  );
  // 1,531.32 justos no saldan la #2: 19.63 fueron a mora.
  const unaCuota = allocateInstallmentPayment(moneyToMinor(CUOTA), anotadas);
  assert.equal(unaCuota.lines[0]!.newStatus, 'PARTIAL');
  assert.equal(moneyToMinor(CUOTA) - unaCuota.lines[0]!.newPaidMinor, 1963n);
  // Más de lo exigible: el sobrante adelanta la siguiente cuota (#4, aún sin
  // vencer y sin mora) y no se inventa otro destino.
  const sobra = allocateInstallmentPayment(moneyToMinor('3100.00'), anotadas);
  assert.equal(sobra.unappliedMinor, 0n);
  const c4 = sobra.lines.find((l) => l.installment.id === 'c4')!;
  assert.deepEqual([c4.amountMinor, c4.lateFeeMinor, c4.interestMinor, c4.newStatus], [867n, 0n, 867n, 'PARTIAL']);
  // Más que todo el préstamo: eso sí sobra.
  const todo = allocateInstallmentPayment(moneyToMinor('4700.00'), anotadas);
  assert.equal(todo.unappliedMinor, moneyToMinor('4700.00') - moneyToMinor('4593.96') - 2869n);
});

test('tras un pago parcial la mora del día siguiente corre sobre el saldo que quedó, sin congelarse', () => {
  /*
   * Día 13: la cuota #2 debe 19.63. Entran 1,000: 19.63 a mora y 980.37 a la
   * cuota, que queda en 550.95. Ese mismo día, después del pago, no debe
   * nada (19.63 devengados, 19.63 pagados).
   */
  const pagos = [{ daysAfterDue: 13, amountMinor: moneyToMinor('980.37') }];
  const mismoDia = mora({ days: 13, balance: '550.95', paidMinor: 1963n, schedulePayments: pagos });
  assert.equal(mismoDia.accruedMinor, 1963n, 'el día del pago se devenga entero sobre el saldo anterior');
  assert.equal(mismoDia.outstandingMinor, 0n);

  // Un segundo cobro el mismo día ve exactamente la misma mora.
  const segundoCobro = mora({ days: 13, balance: '50.95', paidMinor: 1963n, schedulePayments: [
    ...pagos, { daysAfterDue: 13, amountMinor: moneyToMinor('500.00') }
  ] });
  assert.equal(segundoCobro.outstandingMinor, 0n);

  /*
   * Día 14: sobre 550.95 corre 0.54 al día. Con la base recalculada hacia
   * atrás sobre el saldo de hoy, lo devengado (550.95 × 36 % × 14 / 365 =
   * 7.61) quedaba por debajo de lo ya pagado (19.63) y la mora no volvía a
   * aparecer en 36 días. Eso era el defecto: la cuota seguía vencida y no
   * devengaba nada.
   */
  const diaSiguiente = mora({ days: 14, balance: '550.95', paidMinor: 1963n, schedulePayments: pagos });
  assert.equal(balanceDaysNumerator({ terms: TERMS, overdueBalanceMinor: moneyToMinor('550.95'), daysOverdue: 14, isOldestOverdue: false, schedulePayments: pagos }),
    55095n * 14n + 98037n * 13n);
  assert.equal(diaSiguiente.accruedMinor, 2018n, '19.63 de los 13 días anteriores + 0.54 de hoy, redondeado una vez');
  assert.equal(diaSiguiente.outstandingMinor, 55n);
  assert.ok(diaSiguiente.outstandingMinor > 0n, 'la mora restante no se congela');
  // Y sigue creciendo 0.54/0.55 por día sobre el saldo restante, no 1.51.
  const dosDias = mora({ days: 15, balance: '550.95', paidMinor: 1963n, schedulePayments: pagos });
  assert.equal(dosDias.outstandingMinor, 109n);
  assert.equal(dailyLateFeeAccrualMinor({ terms: TERMS, overdueBalanceMinor: moneyToMinor('550.95'), daysOverdue: 14, isOldestOverdue: false, paidMinor: 1963n, schedulePayments: pagos }), 54n);
  // No se cobra mora sobre lo ya pagado: sin el pago, el día 14 costaría 21.14.
  assert.equal(mora({ days: 14 }).accruedMinor, 2114n);
});

test('un pago anterior al vencimiento no altera la base; la gracia recorta los días de cada tramo', () => {
  // Pagó 500 antes de vencer: la cuota vencida ya era de 1,031.32.
  const antes = mora({ days: 13, balance: '1031.32', schedulePayments: [{ daysAfterDue: -3, amountMinor: 50000n }] });
  assert.equal(antes.accruedMinor, mora({ days: 13, balance: '1031.32' }).accruedMinor);
  // Con 5 días de gracia y un pago el día 3, ese pago no devengó ningún día.
  const conGracia = lateFeeBreakdown({
    terms: { ...TERMS, graceDays: 5 }, overdueBalanceMinor: moneyToMinor('550.95'), daysOverdue: 13,
    isOldestOverdue: false, schedulePayments: [{ daysAfterDue: 3, amountMinor: 98037n }]
  });
  assert.equal(conGracia.accruedMinor, lateFeeBreakdown({ terms: { ...TERMS, graceDays: 5 }, overdueBalanceMinor: moneyToMinor('550.95'), daysOverdue: 13, isOldestOverdue: false }).accruedMinor);
});

test('condonar hoy deja cero y mañana vuelve a devengar solo el día nuevo', () => {
  const hoy = mora({ days: 13, waivedMinor: 1963n });
  assert.equal(hoy.outstandingMinor, 0n);
  const manana = mora({ days: 14, waivedMinor: 1963n });
  assert.equal(manana.outstandingMinor, 151n, 'lo condonado no vuelve a cobrarse');
  // Condonación parcial: se resta tal cual.
  assert.equal(mora({ days: 13, waivedMinor: 500n }).outstandingMinor, 1463n);
  assert.equal(minorToMoneyNumber(mora({ days: 13, waivedMinor: 500n }).outstandingMinor), 14.63);
});

test('avance de fecha operativa: con dos préstamos iguales, 57.38 hoy y 63.42 mañana', () => {
  const hoy = annotateLateFees(cuotas, { terms: TERMS, operationalDate: '2026-09-20', settled: new Map() });
  const manana = annotateLateFees(cuotas, { terms: TERMS, operationalDate: '2026-09-21', settled: new Map() });
  const suma = (lista: typeof hoy) => lista.reduce((s, c) => s + c.lateFeeDueMinor, 0n);
  assert.equal(suma(hoy) * 2n, 5738n);
  assert.equal(suma(manana) * 2n, 6342n, '+6.04: 4 cuotas × 1.51');
  // La cuota #4 vence el 21: ese día aún no está vencida ni devenga.
  assert.equal(manana.find((c) => c.id === 'c4')!.lateFeeDueMinor, 0n);
  const pasadoManana = annotateLateFees(cuotas, { terms: TERMS, operationalDate: '2026-09-22', settled: new Map() });
  assert.equal(pasadoManana.find((c) => c.id === 'c4')!.lateFeeDueMinor, 151n);
});
