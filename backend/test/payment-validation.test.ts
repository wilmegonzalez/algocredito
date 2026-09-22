import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentSchema } from '../src/modules/payments/payments.schemas.js';

const browserPayment = {
  loanId: 'f3aabafb-9159-4d28-807a-640f9dc57a46',
  amount: 5_000,
  paymentDate: '2026-07-25T17:28:00-04:00',
  method: 'CASH',
  paymentType: 'INSTALLMENT',
  principalStrategy: null,
  reference: '',
  notes: '',
  idempotencyKey: '629ae6b8-1405-49b7-bfea-81b6e44aa5f7',
  deviceId: '6f2afda2-5eb6-422c-b18a-dd0976b8ce34',
  latitude: null,
  longitude: null,
  evidenceUrls: []
};

test('accepts the regular installment payload produced by Angular', () => {
  const parsed = paymentSchema.parse(browserPayment);
  assert.equal(parsed.paymentType, 'INSTALLMENT');
  assert.equal(parsed.principalStrategy, null);
  assert.equal(parsed.paymentDate, '2026-07-25T21:28:00.000Z');
  assert.equal(parsed.collectorIsRecorder, false);
  assert.equal(parsed.collectedByUserId, undefined);
});

test('accepts a principal payment only with an explicit recalculation strategy', () => {
  const parsed = paymentSchema.parse({
    ...browserPayment,
    paymentType: 'PRINCIPAL',
    principalStrategy: 'REDUCE_TERM'
  });
  assert.equal(parsed.paymentType, 'PRINCIPAL');
  assert.equal(parsed.principalStrategy, 'REDUCE_TERM');
});

test('only attributes the recorder when the request confirms it explicitly', () => {
  const parsed = paymentSchema.parse({
    ...browserPayment,
    collectorIsRecorder: true
  });
  assert.equal(parsed.collectorIsRecorder, true);
  assert.equal(parsed.collectedByUserId, undefined);
});

test('allows missing collector evidence without inventing an attribution', () => {
  const parsed = paymentSchema.parse({
    ...browserPayment,
    collectorIsRecorder: false,
    collectedByUserId: null
  });
  assert.equal(parsed.collectorIsRecorder, false);
  assert.equal(parsed.collectedByUserId, null);
});
