import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  maskAccountNumber, maskName, transferCreateSchema, transferFingerprint, transferReversalRequestSchema
} from '../src/modules/accounts/account-transfer.rules.js';

/** Transferencias internas (169): contrato de entrada, huella y datos del beneficiario. */
test('transferencias: importe exacto, concepto obligatorio y huella estable', () => {
  const base = { holderClientId: randomUUID(), destinationAccountId: randomUUID(), amount: '1500', concept: 'Pago',
    idempotencyKey: randomUUID() };
  const parsed = transferCreateSchema.parse(base);
  assert.equal(parsed.amount, '1500.00');
  assert.throws(() => transferCreateSchema.parse({ ...base, amount: '0' }), /mayor que cero/);
  assert.throws(() => transferCreateSchema.parse({ ...base, amount: '1.001' }), /Importe inválido/);
  assert.throws(() => transferCreateSchema.parse({ ...base, concept: 'x' }), /concepto/);
  assert.throws(() => transferCreateSchema.parse({ ...base, currency: 'USD' }), /Unrecognized/);
  const origin = randomUUID(), actor = randomUUID();
  assert.equal(transferFingerprint(origin, actor, parsed), transferFingerprint(origin, actor, { ...parsed }));
  assert.notEqual(transferFingerprint(origin, actor, parsed), transferFingerprint(origin, actor, { ...parsed, amount: '1500.01' }));
  assert.notEqual(transferFingerprint(origin, actor, parsed), transferFingerprint(randomUUID(), actor, parsed));
  assert.throws(() => transferReversalRequestSchema.parse({ reason: 'Error', evidence: 'corta', idempotencyKey: randomUUID() }), /evidencia/);
});

test('transferencias: el beneficiario y la contraparte se enmascaran', () => {
  assert.equal(maskName('Ana', 'Pérez Gómez'), 'A** P**** G****');
  assert.equal(maskName(null, null), '');
  assert.equal(maskAccountNumber('AHO-2026-000123'), '••••0123');
  assert.equal(maskAccountNumber('123'), '123');
});
