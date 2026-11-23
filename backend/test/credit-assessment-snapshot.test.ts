import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCreditIndicators, captureCreditScenario, creditAssessmentInput, maxCaptureLength, verifiedCreditScenario
} from '../src/modules/loans/credit-assessment-snapshot.js';

const id = '10000000-1000-4000-8000-100000000000';
const actor = { tenantId: id, userId: '20000000-1000-4000-8000-100000000000' };
const today = '2026-10-29';
const firstPaymentDate = '2026-11-19';
const product = { id, name: 'Crédito de prueba', annualInterestRate: 15, version: 2,
  minimumInterestRate: null, maximumInterestRate: null, calculationMethod: 'FRENCH_AMORTIZATION' };
const terms = { productId: id, principal: 100_000, annualInterestRate: 15, installmentCount: 520,
  currency: 'DOP', termsRevision: 2, frequency: 'WEEKLY', firstPaymentDate };
const simulation = { ...terms, product, policyVersionId: id, policyHash: 'b'.repeat(64),
  interestRateSource: 'PRODUCT', operationalDate: today,
  charges: [{ description: 'Gasto sintético', amount: 123, category: 'OTHER' }],
  summary: { firstInstallment: 1400.01, regularInstallment: 1300, totalInterest: 1.01, totalCharges: 123, totalPayable: 44_001 },
  schedule: Array.from({ length: 520 }, (_, index) => ({
    dueDate: index < 2 ? '2026-11-19' : new Date(Date.UTC(2026, 11 + index, 5)).toISOString().slice(0, 10),
    totalAmount: index === 0 ? 1400.01 : 1300
  })) };

test('la captura del cronograma máximo cabe en el límite y solo la recupera su emisor', () => {
  const capture = captureCreditScenario(simulation, actor);
  assert.ok(capture.length < maxCaptureLength);
  const verified = verifiedCreditScenario(capture, actor);
  assert.equal(verified.dueAmounts.length, 520);
  assert.deepEqual(verified.dueAmounts[0], [firstPaymentDate, 1400.01]);
  assert.equal(verified.product.version, 2);
  assert.throws(() => verifiedCreditScenario(capture, { ...actor, tenantId: actor.userId }));
  assert.throws(() => verifiedCreditScenario(capture, { ...actor, userId: id }));
});

test('nulos, monedas y cronograma histórico conservan su significado', () => {
  const capture = captureCreditScenario(simulation, actor);
  const verified = verifiedCreditScenario(capture, actor);
  const input = creditAssessmentInput.parse({
    reason: 'Evidencia sintética', expectedVersion: 0, idempotencyKey: id, reviewDate: today, sources: 'Fuente',
    observations: '', entries: [{ kind: 'income', currency: 'DOP', amount: 5000 },
      { kind: 'expenses', currency: 'DOP', amount: 3000 }, { kind: 'obligations', currency: 'DOP', amount: 200 }],
    documentIds: [], scenarios: [{ capture }], selectedScenario: 0
  });
  const stored = buildCreditIndicators(input, verified, terms, today);
  assert.equal(stored.status, 'COMPARABLE_AT_RECORDING');
  assert.equal(stored.comparison?.dueAmount, 2700.01);
  assert.equal(stored.comparison?.remaining, -900.01);
  assert.equal(buildCreditIndicators(input, verified, terms, '2026-10-30').status, 'REFERENCE_ONLY');
  const incomplete = buildCreditIndicators({ ...input, entries: [...input.entries,
    { kind: 'income', currency: 'USD', amount: null }] }, verified, terms, today);
  assert.equal(incomplete.status, 'INCOMPLETE');
  assert.equal(incomplete.comparison, null);
});
