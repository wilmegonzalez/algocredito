import assert from 'node:assert/strict';
import test from 'node:test';
import { capitalRepaymentProgress } from '../src/modules/dashboard/dashboard.service.js';

// These are presentation tests over supplied canonical values, not another
// allocation engine. Persisted financial producers are exercised separately.
const project = (original: bigint, paid: bigint, disbursed = true) => capitalRepaymentProgress({
  principalMinor: original, principalPaidMinor: paid
}, disbursed ? 'confirmed disbursement timestamp' : null);

test('Dashboard capital: missing, zero or negative denominator is unavailable', () => {
  for (const original of [0n, -1n]) {
    assert.equal(project(original, 0n).percentage, null);
    assert.equal(project(original, 0n).state, 'INVALID_BASE');
  }
  assert.equal(capitalRepaymentProgress(undefined, null).state, 'INVALID_BASE');
});
test('Dashboard capital: no disbursement is not 0% repayment', () => {
  assert.equal(project(10000000n, 0n, false).percentage, null);
});
test('Dashboard capital: decimal amounts use cents without monetary floating point', () => {
  assert.equal(project(100005n, 99605n).percentage, 99.6);
  assert.equal(project(3n, 1n).percentage, 33.3333);
});
test('Dashboard capital: almost repaid cannot round up to full repayment', () => {
  assert.equal(project(100000000n, 99999999n).percentage, 99.9999);
  assert.equal(project(100000000n, 100000000n).percentage, 100);
});
test('Dashboard capital: anomalies are explicit and never clamped', () => {
  const over = project(10000n, 12500n);
  assert.equal(over.percentage, 125); assert.equal(over.state, 'INCONSISTENT');
  const negative = project(10000n, -100n);
  assert.equal(negative.percentage, -1); assert.equal(negative.state, 'INCONSISTENT');
});
test('Dashboard capital: canonical monetary facts remain decimal strings', () => {
  assert.deepEqual(project(10000000n, 2500000n), {
    originalPrincipal: '100000.00', amortizedPrincipal: '25000.00', percentage: 25, state: 'AVAILABLE'
  });
});
