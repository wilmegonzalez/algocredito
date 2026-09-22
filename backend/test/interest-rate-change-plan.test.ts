import assert from 'node:assert/strict';
import test from 'node:test';
import {
  planRateChange,
  type CuotaVigente
} from '../src/modules/loans/interest-rate-change.logic.js';

/** Calendario de seis cuotas mensuales, tres vencidas y tres por vencer. */
function calendario(overrides: Partial<CuotaVigente>[] = []): CuotaVigente[] {
  return ['2026-06-15', '2026-07-15', '2026-08-15',
          '2026-09-15', '2026-10-15', '2026-11-15']
    .map((dueDate, posicion) => ({
      id: `cuota-${posicion + 1}`,
      installmentNumber: posicion + 1,
      dueDate,
      principalAmount: 1000,
      interestAmount: 100,
      totalAmount: 1100,
      paidAmount: 0,
      ...(overrides[posicion] ?? {})
    }));
}

const hoy = '2026-08-25';

test('solo se rehace lo que vence desde la fecha de vigencia', () => {
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2026-09-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  // Las tres vencidas y la de agosto se quedan intactas.
  assert.deepEqual(plan.kept.map((c) => c.installmentNumber), [1, 2, 3]);
  assert.deepEqual(plan.replaced.map((c) => c.installmentNumber), [4, 5, 6]);
  assert.equal(plan.outstandingPrincipal, 3000);
  // La numeración continúa donde estaba: el cliente ya conoce sus cuotas por
  // número, y renumerar desde 1 le cambiaría el nombre a todas.
  assert.equal(plan.firstInstallmentNumber, 4);
  assert.equal(plan.firstDueDate, '2026-09-15');
});

test('el límite es inclusivo: la cuota que vence ese mismo día se rehace', () => {
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2026-11-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.equal(plan.ok, true);
  if (plan.ok) assert.deepEqual(plan.replaced.map((c) => c.installmentNumber), [6]);
});

test('una vigencia anterior a hoy se rechaza', () => {
  /*
   * Es la garantía de que esto no puede volverse retroactivo. Aceptar una
   * fecha pasada reescribiría cuotas ya comunicadas, y posiblemente cobradas.
   */
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2026-07-01',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.deepEqual(plan, { ok: false, error: 'EFFECTIVE_DATE_IN_PAST' });
});

test('una cuota futura con pagos aplicados bloquea el cambio', () => {
  const plan = planRateChange({
    installments: calendario([{}, {}, {}, {}, { paidAmount: 250 }]),
    effectiveFrom: '2026-09-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.equal(plan.error, 'INSTALLMENT_ALREADY_PAID');
  assert.equal(
    'installmentNumber' in plan ? plan.installmentNumber : 0,
    5,
    'debe señalar cuál cuota lo impide'
  );
});

test('sin nada por vencer desde esa fecha no hay qué recalcular', () => {
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2027-01-01',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.deepEqual(plan, { ok: false, error: 'NOTHING_TO_RECALCULATE' });
});

test('cambiar a la misma tasa se rechaza antes de tocar nada', () => {
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2026-09-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 20.00001
  });
  assert.deepEqual(plan, { ok: false, error: 'SAME_RATE' });
});

test('las cuotas ya pagadas antes de la vigencia no estorban', () => {
  // Lo normal: las tres primeras cobradas. No deben impedir nada, porque
  // quedan fuera del tramo que se rehace.
  const plan = planRateChange({
    installments: calendario([
      { paidAmount: 1100 }, { paidAmount: 1100 }, { paidAmount: 1100 }
    ]),
    effectiveFrom: '2026-09-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.equal(plan.ok, true);
  if (plan.ok) assert.equal(plan.kept.length, 3);
});

test('el capital base sale del calendario, no del saldo total', () => {
  /*
   * Si se tomara el saldo pendiente completo se estaría recapitalizando el
   * interés de cuotas anteriores: el cliente pagaría interés sobre interés.
   */
  const plan = planRateChange({
    installments: calendario(),
    effectiveFrom: '2026-09-15',
    operationalDate: hoy,
    currentRate: 20,
    newRate: 15
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  const totalPendiente = plan.replaced
    .reduce((suma, cuota) => suma + cuota.totalAmount, 0);
  assert.equal(totalPendiente, 3300);
  assert.equal(plan.outstandingPrincipal, 3000, 'solo capital, sin intereses');
});
