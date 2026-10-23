import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  accrualSegments, addDays, daysBetween, derivedUuid, INTEREST_REQUIRED_SCHEMA_VERSION, minorText, moneyMinor, monthEnd, periodEnd,
  quarterEnd, reversalRequestSchema, settleSchema, termsRequestSchema
} from '../src/modules/accounts/account-interest.rules.js';

/** Intereses de ahorro (173): validación de condiciones, calendario de tramos e importes exactos. */
const terms = (extra: Record<string, unknown> = {}) => ({
  remunerated: true, annualRate: '4.250000', dayCount: 'ACT_365F', balanceBasis: 'LEDGER', minBalance: '0',
  postingFrequency: 'MONTHLY', suspendedPolicy: 'ACCRUE', taxTreatment: 'NO_WITHHOLDING_DECLARED',
  taxBasis: 'Dictamen fiscal interno', effectiveFrom: '2026-11-01', reason: 'Tasa vigente', idempotencyKey: randomUUID(), ...extra
});

test('intereses: condiciones válidas, tasa 0 a 99.999999 sin negativos ni más de seis decimales', () => {
  assert.equal(INTEREST_REQUIRED_SCHEMA_VERSION, 173);
  assert.equal(termsRequestSchema.parse(terms()).annualRate, '4.250000');
  assert.ok(termsRequestSchema.parse(terms({ annualRate: '0' })));
  assert.ok(termsRequestSchema.parse(terms({ annualRate: '99.999999' })));
  for (const annualRate of ['-1', '100', '4.1234567', '1e2', '']) {
    assert.throws(() => termsRequestSchema.parse(terms({ annualRate })), annualRate);
  }
  assert.throws(() => termsRequestSchema.parse(terms({ dayCount: 'ACT_ACT' })));
  assert.throws(() => termsRequestSchema.parse(terms({ postingFrequency: 'DAILY' })));
  assert.throws(() => termsRequestSchema.parse(terms({ minBalance: '-1' })));
  assert.throws(() => termsRequestSchema.parse(terms({ effectiveFrom: '01/11/2026' })));
  assert.throws(() => termsRequestSchema.parse({ ...terms(), extra: true }), 'sin campos desconocidos');
});

test('intereses: remunerar exige declaración fiscal; sin remuneración, tasa 0 y sin tratamiento fiscal', () => {
  assert.throws(() => termsRequestSchema.parse(terms({ taxTreatment: null })), /tratamiento fiscal/);
  assert.throws(() => termsRequestSchema.parse(terms({ taxBasis: 'x' })), /tratamiento fiscal/);
  assert.throws(() => termsRequestSchema.parse(terms({ taxTreatment: 'WITHHOLDING_10' })));
  const off = { remunerated: false, annualRate: '0', taxTreatment: null, taxBasis: null };
  assert.equal(termsRequestSchema.parse(terms(off)).remunerated, false);
  assert.throws(() => termsRequestSchema.parse(terms({ ...off, annualRate: '1' })), /tasa es 0/);
  assert.throws(() => termsRequestSchema.parse(terms({ ...off, taxTreatment: 'NO_WITHHOLDING_DECLARED' })), /tratamiento fiscal/);
  assert.throws(() => settleSchema.parse({ reason: 'no', idempotencyKey: randomUUID() }));
  assert.ok(reversalRequestSchema.parse({ reason: 'Tasa mal configurada', idempotencyKey: randomUUID() }));
});

test('intereses: fechas de calendario sin zona, fin de mes y de trimestre, bisiesto y cambio de año', () => {
  assert.equal(addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(addDays('2025-02-28', 1), '2025-03-01');
  assert.equal(addDays('2025-12-31', 1), '2026-01-01');
  assert.equal(monthEnd('2024-02-10'), '2024-02-29');
  assert.equal(monthEnd('2026-04-30'), '2026-04-30');
  assert.equal(quarterEnd('2026-02-15'), '2026-03-31');
  assert.equal(quarterEnd('2026-12-01'), '2026-12-31');
  assert.equal(periodEnd('2026-08-01', 'QUARTERLY'), '2026-09-30');
  assert.equal(periodEnd('2026-08-01', 'MONTHLY'), '2026-08-31');
  assert.equal(daysBetween('2024-02-01', '2024-02-29'), 29);
  assert.equal(daysBetween('2025-12-15', '2026-01-14'), 31);
});

test('intereses: los tramos de devengo son meses cerrados y nunca cruzan de mes', () => {
  // Cursor a mitad de mes (apertura): el primer tramo empieza ese día.
  assert.deepEqual(accrualSegments('2026-08-17', '2026-10-22'), [
    { start: '2026-08-17', end: '2026-08-31', partial: false },
    { start: '2026-09-01', end: '2026-09-30', partial: false }]);
  // El mes en curso no se devenga hasta terminar.
  assert.deepEqual(accrualSegments('2026-10-01', '2026-10-22'), []);
  // Cambio de año.
  assert.deepEqual(accrualSegments('2025-12-01', '2026-01-31').map(s => s.end), ['2025-12-31', '2026-01-31']);
  // Liquidación anticipada: también el mes parcial hasta ayer.
  assert.deepEqual(accrualSegments('2026-09-01', '2026-10-22', '2026-10-22'), [
    { start: '2026-09-01', end: '2026-09-30', partial: false },
    { start: '2026-10-01', end: '2026-10-22', partial: true }]);
  assert.deepEqual(accrualSegments('2026-10-23', '2026-10-22', '2026-10-22'), []);
});

test('intereses: importes exactos en centavos, sin Number', () => {
  assert.equal(moneyMinor('9999999999999999.99'), 999999999999999999n);
  assert.equal(moneyMinor('0.5'), 50n);
  assert.equal(moneyMinor('-12.34'), -1234n);
  assert.equal(minorText(999999999999999999n), '9999999999999999.99');
  assert.equal(minorText(-5n), '-0.05');
  assert.equal(minorText(moneyMinor('41.10') + moneyMinor('0.01')), '41.11');
  const uuid = derivedUuid('reverso:1');
  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(derivedUuid('reverso:1'), uuid);
  assert.notEqual(derivedUuid('reverso:2'), uuid);
});
