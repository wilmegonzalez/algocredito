import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';

const context = { tenantId: randomUUID(), correlationId: randomUUID() };
const options = { baseUrl: 'https://never-contact.invalid', apiKey: 'billing_matrix_synthetic_key',
  secret: 'billing-matrix-synthetic-secret-never-production', timeoutMs: 100, maxRetries: 0, backoffMs: 1 };
const method = { success: true, data: { tenant_id: 71001, tiene_tarjeta: true,
  apta_para_cobro: true, tarjetas_activas: 2, tarjeta: { metodo_pago_id: 31,
    marca: 'visa', ultimos_4: '0747', texto: 'Visa ****0747', vence: '12/2099',
    vencida: false, predeterminada: false } } };

test('contrato #21: default ausente es válido; existencia y vencimiento definen aptitud', () => {
  for (const payload of [method,
    { success: true, data: { tenant_id: 71001, tiene_tarjeta: false,
      apta_para_cobro: false, tarjetas_activas: 0, tarjeta: null } },
    { ...method, data: { ...method.data, apta_para_cobro: false,
      tarjeta: { ...method.data.tarjeta, vencida: true, vence: '01/2000' } } },
    { ...method, data: { ...method.data, apta_para_cobro: false,
      tarjeta: { ...method.data.tarjeta, vencida: null, vence: null } } }
  ]) assert.equal(responseSchemas.GET_PAYMENT_METHOD.safeParse(payload).success, true);
});

test('contrato #21: no acepta apta=true sin vencimiento legible', () => {
  const payload = { ...method, data: { ...method.data,
    tarjeta: { ...method.data.tarjeta, vence: null } } };
  assert.equal(responseSchemas.GET_PAYMENT_METHOD.safeParse(payload).success, false);
});

for (const status of [401, 403, 409, 402, 429, 500])
  test(`S2S #21 HTTP ${status}: rechazo, código seguro y retry acotado`, async () => {
    let attempts = 0;
    const logs: unknown[] = [];
    const client = new AlgoBackClient(options, { log: event => logs.push(event), fetch: async () => {
      attempts++; return Response.json({ success: false, message: 'sp_unsafe_not_for_logs' }, { status });
    } });
    await assert.rejects(client.request({ ...context, operation: 'GET_PAYMENT_METHOD', externalId: 71001 }),
      (error: unknown) => error instanceof AlgoBackError && error.httpStatus === status && !error.uncertain);
    assert.equal(attempts, 1); assert.equal(logs.length, 1);
    assert.ok(!JSON.stringify(logs).includes('sp_unsafe'));
  });

test('S2S timeout: AbortSignal termina petición; #21 no concede derechos', async () => {
  const client = new AlgoBackClient(options, { log: () => {}, fetch: async (_url, init) =>
    new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort',
      () => reject(new Error('synthetic timeout')), { once: true })) });
  await assert.rejects(client.request({ ...context, operation: 'GET_PAYMENT_METHOD', externalId: 71001 }),
    (error: unknown) => error instanceof AlgoBackError && error.code === 'ALGOBACK_TIMEOUT' && !error.uncertain);
});

test('S2S #21 respuesta malformada: no se interpreta como ausencia ni éxito', async () => {
  const client = new AlgoBackClient(options, { log: () => {}, fetch: async () =>
    Response.json({ success: true, data: [] }) });
  await assert.rejects(client.request({ ...context, operation: 'GET_PAYMENT_METHOD', externalId: 71001 }),
    (error: unknown) => error instanceof AlgoBackError && error.code === 'ALGOBACK_RESPONSE_INVALID');
});

for (const message of ['PAN 4111111111111111 rechazado', 'CVC: 123 inválido', 'CVV=1234',
  'sp_ephemeral_echo_not_safe'])
  test(`mensaje externo de rechazo se sanitiza (${message.split(' ')[0]})`, async () => {
    const logs: unknown[] = [];
    const client = new AlgoBackClient(options, { log: event => logs.push(event), fetch: async () =>
      Response.json({ success: false, message }, { status: 402 }) });
    await assert.rejects(client.request({ ...context, operation: 'CHARGE_SUBSCRIPTION',
      externalId: 72001, idempotencyKey: randomUUID(), beforeAttempt: async () => {} }),
      (error: unknown) => error instanceof AlgoBackError && error.remoteMessage === null
        && !error.message.includes(message));
    assert.ok(!JSON.stringify(logs).includes(message));
  });
