import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { createPaymentSessionSchema, responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';

// Characterize the currently implemented contract. No test below certifies
// AlgoBack's real authorization, locks or absence of financial obligations.
test('card deletion #12: current request does not accept an undocumented instrument binding', () => {
  const body = { tenant_id: 32001, proposito: 'eliminar_tarjeta' };
  assert.equal(createPaymentSessionSchema.safeParse(body).success, true);
  assert.equal(createPaymentSessionSchema.safeParse({ ...body, metodo_pago_id: 31 }).success, false);
});

test('card deletion #12: an opaque token and expiry do not attest an instrument scope', () => {
  const data = { token: 'synthetic_delete_token_never_real', expira_en: '2099-12-31T00:00:00Z' };
  const parsed = responseSchemas.CREATE_PAYMENT_SESSION.parse({ success: true, data });
  assert.deepEqual(Object.keys(parsed.data).sort(), ['expira_en','token']);
  assert.equal(responseSchemas.CREATE_PAYMENT_SESSION.safeParse({ success: true,
    data: { ...data, metodo_pago_id: 31 } }).success, false);
});

test('card deletion #21: chargeability does not certify detachment eligibility or all subscriptions', () => {
  const data = { tenant_id: 32001, tiene_tarjeta: true, apta_para_cobro: true,
    tarjetas_activas: 1, tarjeta: { metodo_pago_id: 31, marca: 'visa', ultimos_4: '0747',
      texto: 'VISA ****0747', vence: '12/2099', vencida: false, predeterminada: true } };
  assert.equal(responseSchemas.GET_PAYMENT_METHOD.parse({ success: true, data }).data.apta_para_cobro, true);
  assert.equal(responseSchemas.GET_PAYMENT_METHOD.safeParse({ success: true,
    data: { ...data, obligaciones_pendientes: false } }).success, false);
});

test('card deletion #12: existing monetary idempotency cannot silently be assumed for session issuance', async () => {
  let requests = 0;
  const client = new AlgoBackClient({ baseUrl: 'https://never-contact.invalid',
    apiKey: 'synthetic_delete_contract_key', secret: 'synthetic-delete-contract-secret-never-real-0001',
    timeoutMs: 100, maxRetries: 0, backoffMs: 1 }, { log: () => {}, fetch: async () => {
    requests++; throw new Error('Unexpected transport');
  } });
  await assert.rejects(client.request({ tenantId: randomUUID(), correlationId: randomUUID(),
    operation: 'CREATE_PAYMENT_SESSION', body: { tenant_id: 32001, proposito: 'eliminar_tarjeta' },
    idempotencyKey: randomUUID() }), (error: unknown) => {
    assert.equal((error as { code: string }).code, 'ALGOBACK_IDEMPOTENCY_REQUIRED'); return true;
  });
  assert.equal(requests, 0);
});
