import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { AlgoBackClient, retryAfterMilliseconds } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { signAlgoBack, operationFingerprint } from '../src/modules/subscriptions/algoback/algoback.signature.js';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import type { SafeRequestLog } from '../src/modules/subscriptions/algoback/algoback.types.js';
import {
  ALGOBACK_PLANS_CONTRACT_FIXTURE,
  algoBackPlansCurrentResponseFixture
} from './fixtures/algoback-plans-contract.fixture.js';

// Synthetic secrets only. No real AlgoBack endpoint or account is contacted.
const secret = 'test-only-hmac-secret-never-use-in-production';
const apiKey = 'test_only_api_key_106';
const context = { tenantId: randomUUID(), correlationId: randomUUID() };
const timestamp = 1757150000000;
const plans = ALGOBACK_PLANS_CONTRACT_FIXTURE;
const approved = { success: true, data: { pago_id: 302, resultado: 'aprobado' } };
const json = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
};
async function fixture(t: test.TestContext,
  handler: (request: IncomingMessage, response: ServerResponse, body: string) => void,
  options: { maxRetries?: number; timeoutMs?: number } = {}) {
  const logs: SafeRequestLog[] = [];
  const sleeps: number[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    handler(request, response, Buffer.concat(chunks).toString('utf8'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const client = new AlgoBackClient({ baseUrl: `http://127.0.0.1:${address.port}`,
    apiKey, secret, allowLocalHttp: true, timeoutMs: options.timeoutMs ?? 1000,
    maxRetries: options.maxRetries ?? 2, backoffMs: 10 }, {
    now: () => timestamp, random: () => 1,
    sleep: async ms => { sleeps.push(ms); }, log: event => logs.push(event)
  });
  return { client, logs, sleeps };
}
test('HMAC: vector entregado, timestamp epoch ms, GET sin body y método uppercase', () => {
  const emptyHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const base = `GET\n/api/w/planes\n1757150000000\n${emptyHash}`;
  assert.equal(createHash('sha256').update('').digest('hex'), emptyHash);
  assert.equal(signAlgoBack({ method: 'get', pathWithQuery: '/api/w/planes', timestamp,
    body: '', secret }), createHmac('sha256', secret).update(base).digest('hex'));
});
test('firma cubre exactamente querystring, UTF-8 y bytes enviados; sin credenciales en URL/log', async t => {
  const observed: { method: string; path: string; body: string; signature: string }[] = [];
  const { client, logs } = await fixture(t, (request, response, body) => {
    assert.equal(request.headers['x-api-key'], apiKey);
    assert.equal(request.headers['x-timestamp'], String(timestamp));
    observed.push({ method: request.method!, path: request.url!, body, signature: String(request.headers['x-firma']) });
    json(response, request.method === 'GET'
      ? { success: true, data: [], paginacion: { page: 2, limit: 25, total: 0 } }
      : { success: true, data: { tenant_id: 1301, secret: 'must-be-stripped' } });
  });
  await client.request({ ...context, operation: 'GET_PAYMENTS', externalId: 950,
    query: { desde: '2026-09-01', hasta: '2026-09-07', page: 2 } });
  let reads = 0;
  const result = await client.request({ ...context, operation: 'CREATE_CUSTOMER',
    body: { get nombre() { reads++; return 'Crédito prueba'; }, rnc: '131234567',
      email_notificaciones: 'facturacion@example.test' } });
  assert.equal(reads, 1, 'input is parsed once and never reconstructed after signing');
  assert.deepEqual(result, { success: true, data: { tenant_id: 1301 } });
  assert.equal(observed[0].path, '/api/w/suscripciones/950/pagos?desde=2026-09-01&hasta=2026-09-07&page=2');
  assert.equal(observed[0].body, '');
  assert.equal(observed[1].body, '{"nombre":"Crédito prueba","rnc":"131234567","email_notificaciones":"facturacion@example.test"}');
  for (const request of observed) {
    const hash = createHash('sha256').update(Buffer.from(request.body, 'utf8')).digest('hex');
    assert.equal(request.signature, createHmac('sha256', secret)
      .update(`${request.method}\n${request.path}\n${timestamp}\n${hash}`).digest('hex'));
  }
  assert.ok(!JSON.stringify(logs).includes(apiKey));
  assert.ok(!JSON.stringify(logs).includes(secret));
  assert.ok(!JSON.stringify(logs).includes('Crédito prueba'));
});
for (const [status, code] of [[401, 'ALGOBACK_UNAUTHORIZED'], [404, 'ALGOBACK_NOT_FOUND'],
  [409, 'ALGOBACK_CONFLICT'], [422, 'ALGOBACK_VALIDATION_FAILED']] as const) {
  test(`HTTP ${status}: normalizado, sin retry ni eco sensible`, async t => {
    let requests = 0;
    const { client, logs } = await fixture(t, (_request, response) => {
      requests++; json(response, { success: false, code: secret, message: apiKey }, status);
    });
    await assert.rejects(client.request({ ...context, operation: 'GET_PLANS' }), error => {
      assert.ok(error instanceof AlgoBackError);
      assert.equal(error.httpStatus, status); assert.equal(error.code, code);
      assert.ok(!String(error).includes(apiKey)); assert.ok(!JSON.stringify(error).includes(secret));
      return true;
    });
    assert.equal(requests, 1);
    assert.ok(!JSON.stringify(logs).includes(secret));
  });
}
test('429: Retry-After y backoff exponencial; GET se reintenta', async t => {
  let count = 0;
  const { client, sleeps } = await fixture(t, (_request, response) => {
    if (++count <= 2) { response.setHeader('Retry-After', '2'); json(response, {}, 429); }
    else json(response, plans);
  });
  assert.deepEqual(await client.request({ ...context, operation: 'GET_PLANS' }), plans);
  assert.equal(count, 3); assert.deepEqual(sleeps, [2000, 2000]);
  assert.equal(retryAfterMilliseconds(new Date(timestamp + 5000).toUTCString(), timestamp), 5000);
  assert.equal(retryAfterMilliseconds('invalid', timestamp), null);
  assert.equal(retryAfterMilliseconds('9'.repeat(400), timestamp), null);
});
test('5xx: retry GET acotado; errores HTML mantienen código HTTP', async t => {
  let count = 0;
  const { client, sleeps } = await fixture(t, (_request, response) => {
    count++; response.writeHead(503); response.end('<html>gateway</html>');
  });
  await assert.rejects(client.request({ ...context, operation: 'GET_PLANS' }),
    (error: AlgoBackError) => error.httpStatus === 503 && error.retryable);
  assert.equal(count, 3); assert.deepEqual(sleeps, [10, 20]);
});
test('response inválida: error contractual separado de transporte; no retry', async t => {
  let count = 0;
  const { client } = await fixture(t, (_request, response) => { count++; json(response, { success: true, data: 'bad' }); });
  await assert.rejects(client.request({ ...context, operation: 'GET_PLANS' }),
    (error: AlgoBackError) => error.kind === 'INVALID_RESPONSE');
  assert.equal(count, 1);
});
test('GET_PLANS: acepta la respuesta real actual (contrato canónico + alias coherentes)', async t => {
  const real = algoBackPlansCurrentResponseFixture();
  const { client } = await fixture(t, (_request, response) => { json(response, real); });
  assert.deepEqual(await client.request({ ...context, operation: 'GET_PLANS' }), real);
});
test('GET_PLANS: alias incoherente es ALGOBACK_RESPONSE_INVALID, sin retry', async t => {
  const real = algoBackPlansCurrentResponseFixture();
  real.data[0]!.precio_mensual = 13;
  let count = 0;
  const { client } = await fixture(t, (_request, response) => { count++; json(response, real); });
  await assert.rejects(client.request({ ...context, operation: 'GET_PLANS' }),
    (error: AlgoBackError) => error.code === 'ALGOBACK_RESPONSE_INVALID' && error.httpStatus === 200);
  assert.equal(count, 1);
});
test('GET_PLANS: HTTP 200 fuera del contrato real es ALGOBACK_RESPONSE_INVALID, sin retry', async t => {
  const fueraDeContrato = [
    // Formato interno anterior de AlgoCrédito: ya no es lo que publica AlgoBack.
    { success: true, data: plans.data.map(plan => ({
      plan: plan.codigo, nombre: plan.nombre, moneda: plan.moneda,
      precio_mensual: plan.precios.mensual, precio_anual: plan.precios.anual,
      precio_anual_por_mes: plan.precios.equivalente_mensual_anual,
      limites: plan.limites, modulos: plan.modulos, incluye: []
    })) },
    // Módulo que esta versión de AlgoCrédito no conoce.
    { success: true, data: plans.data.map((plan, index) =>
      index === 0 ? { ...plan, modulos: ['future-module'] } : plan) }
  ];
  for (const body of fueraDeContrato) {
    let count = 0;
    const { client } = await fixture(t, (_request, response) => { count++; json(response, body); });
    await assert.rejects(client.request({ ...context, operation: 'GET_PLANS' }),
      (error: AlgoBackError) => error.kind === 'INVALID_RESPONSE'
        && error.code === 'ALGOBACK_RESPONSE_INVALID' && error.httpStatus === 200);
    assert.equal(count, 1);
  }
});
test('GET_PLANS: un cambio comercial de AlgoBack (12 -> 10) atraviesa el cliente', async t => {
  const body = { success: true, data: plans.data.map((plan, index) => index === 0
    ? { ...plan, nombre: 'Esencial 2027', precios: { mensual: 10, anual: 96, equivalente_mensual_anual: 8 } }
    : plan) };
  const { client } = await fixture(t, (_request, response) => { json(response, body); });
  const result = await client.request({ ...context, operation: 'GET_PLANS' });
  assert.equal(result.data[0]!.precios.mensual, 10);
  assert.equal(result.data[0]!.nombre, 'Esencial 2027');
});
test('GET_PLANS: 10/100/8,33 (equivalente redondeado) se acepta y 8,32 es ALGOBACK_RESPONSE_INVALID', async t => {
  const conEquivalente = (equivalente: number) => ({ success: true, data: plans.data.map((plan, index) => index === 0
    ? { ...plan, precios: { mensual: 10, anual: 100, equivalente_mensual_anual: equivalente } } : plan) });
  const accepted = await fixture(t, (_request, response) => { json(response, conEquivalente(8.33)); });
  const result = await accepted.client.request({ ...context, operation: 'GET_PLANS' });
  assert.deepEqual(result.data[0]!.precios, { mensual: 10, anual: 100, equivalente_mensual_anual: 8.33 });
  const rejected = await fixture(t, (_request, response) => { json(response, conEquivalente(8.32)); });
  await assert.rejects(rejected.client.request({ ...context, operation: 'GET_PLANS' }),
    (error: AlgoBackError) => error.code === 'ALGOBACK_RESPONSE_INVALID' && error.httpStatus === 200);
});
test('timeout cancela transporte; POST #1 incierto jamás se reintenta', async t => {
  let count = 0;
  const { client } = await fixture(t, () => { count++; }, { timeoutMs: 40 });
  await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER',
    body: { nombre: 'Prueba', rnc: '131234567', email_notificaciones: 'test@example.test' } }),
    (error: AlgoBackError) => error.uncertain && error.code === 'ALGOBACK_TIMEOUT');
  assert.equal(count, 1);
});
test('POST #1: 5xx y respuesta perdida/inválida quedan inciertos, sin retry', async t => {
  for (const status of [500, 200]) {
    let count = 0;
    const { client } = await fixture(t, (_request, response) => { count++; json(response, {}, status); });
    await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER',
      body: { nombre: 'Prueba', rnc: '131234567', email_notificaciones: 'test@example.test' } }), (error: AlgoBackError) => error.uncertain);
    assert.equal(count, 1);
  }
});
test('network GET reintentable; redirecciones nunca seguidas', async t => {
  let count = 0;
  const { client } = await fixture(t, (request, response) => {
    if (++count === 1) request.socket.destroy(); else json(response, plans);
  });
  await client.request({ ...context, operation: 'GET_PLANS' });
  assert.equal(count, 2);
  const other = await fixture(t, (_request, response) => {
    response.writeHead(302, { Location: 'https://must-not-contact.invalid/' }); response.end();
  });
  await assert.rejects(other.client.request({ ...context, operation: 'GET_PLANS' }),
    (error: AlgoBackError) => error.httpStatus === 302);
});
for (const operation of ['CHARGE_SUBSCRIPTION', 'VOID_MANUAL_PAYMENT'] as const) {
  test(`${operation}: serialización e Idempotency-Key idénticas durante retry`, async t => {
    const keys: unknown[] = []; const bodies: string[] = []; let recorded = 0;
    const key = randomUUID();
    const input = { ...context, operation, externalId: 950, idempotencyKey: key,
      body: operation === 'CHARGE_SUBSCRIPTION' ? {} : { motivo: 'Transferencia duplicada' },
      beforeAttempt: async () => { recorded++; } };
    const { client } = await fixture(t, (request, response, body) => {
      assert.ok(recorded > keys.length, 'durable attempt must happen before transport');
      keys.push(request.headers['idempotency-key']); bodies.push(body);
      input.idempotencyKey = randomUUID(); // A mutable caller cannot change an in-flight identity.
      json(response, keys.length === 1 ? {} : operation === 'CHARGE_SUBSCRIPTION' ? approved
        : { success: true, data: { pago_id: 302, estado: 'anulado' } }, keys.length === 1 ? 503 : 200);
    });
    await client.request(input);
    assert.deepEqual(keys, [key, key]); assert.equal(bodies[0], bodies[1]);
  });
}
test('contratos bloqueados y datos de tarjeta rechazados antes de red', async t => {
  let count = 0;
  const { client } = await fixture(t, (_request, response) => { count++; json(response, approved); });
  await assert.rejects(client.request({ ...context, operation: 'CHARGE_SUBSCRIPTION', externalId: 950, body: {} }));
  await assert.rejects(client.request({ ...context, operation: 'CHARGE_SUBSCRIPTION', externalId: 950,
    body: {}, idempotencyKey: randomUUID() }));
  await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER',
    body: { nombre: 'Persona', rnc: '00112345673' } }));
  await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER', body: { rnc: '131234567' } }));
  await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER',
    body: { nombre: 'Prueba', rnc: '131234567', cvc: '123' } }));
  assert.equal(count, 0);
  const input = { tenantId: context.tenantId, command: 'MARK_PAID', target: '950', serializedBody: '{}' };
  assert.equal(operationFingerprint(input), operationFingerprint({ ...input }));
  assert.notEqual(operationFingerprint(input), operationFingerprint({ ...input, target: '951' }));
});

test('CREATE_CUSTOMER envía cédula textual con cero inicial y correo', async t => {
  let sent: Record<string, unknown> | null = null;
  const { client } = await fixture(t, (request, response, body) => {
    assert.equal(request.url, '/api/w/clientes');
    sent = JSON.parse(body) as Record<string, unknown>;
    json(response, { success: true, data: { tenant_id: 1302, nombre: 'Persona' } });
  });
  const result = await client.request({ ...context, operation: 'CREATE_CUSTOMER',
    body: { nombre: 'Persona', rnc: '00112345673', email_notificaciones: 'persona@example.test' } });
  assert.equal(result.data.tenant_id, 1302);
  assert.deepEqual(sent, { nombre: 'Persona', rnc: '00112345673', email_notificaciones: 'persona@example.test' });
});

test('CREATE_CUSTOMER conserva mensaje de validación de AlgoBack y permite documento vacío', async t => {
  let sent: Record<string, unknown> | null = null;
  const { client } = await fixture(t, (_request, response, body) => {
    sent = JSON.parse(body) as Record<string, unknown>;
    json(response, { code: 'VALIDATION_ERROR', message: 'El RNC debe tener 9 dígitos (u 11 si es cédula)' }, 400);
  });
  await assert.rejects(client.request({ ...context, operation: 'CREATE_CUSTOMER', body: {
    nombre: 'Persona extranjera', rnc: '', email_notificaciones: 'persona@example.test'
  } }), (error: AlgoBackError) => error.status === 400
    && error.message === 'El RNC debe tener 9 dígitos (u 11 si es cédula)');
  assert.equal(sent?.['rnc'], '');
});

test('YA_SUSCRITO conserva el id remoto sin repetir el POST', async t => {
  let calls = 0;
  const { client } = await fixture(t, (_request, response) => {
    calls++;
    json(response, { code: 'YA_SUSCRITO', suscripcion_id: 950 }, 409);
  });
  await assert.rejects(client.request({ ...context, operation: 'CREATE_SUBSCRIPTION', body: {
    tenant_id: 1301, plan: 'esencial', ciclo: 'mensual', fecha_primer_cobro: '2026-11-01',
    referencia_externa: randomUUID()
  } }), (error: AlgoBackError) => error.code === 'YA_SUSCRITO'
    && error.existingSubscriptionId === 950 && !error.uncertain);
  assert.equal(calls, 1);
});

test('cobro rechazado conserva el motivo sin repetir el cargo', async t => {
  let calls=0;
  const {client}=await fixture(t,(_request,response)=>{
    calls++;
    json(response,{resultado:'declinado',message:'Fondos insuficientes'},402);
  });
  await assert.rejects(client.request({...context,operation:'CHARGE_SUBSCRIPTION',
    externalId:950,body:{},idempotencyKey:randomUUID(),beforeAttempt:async()=>undefined}),
  (error:AlgoBackError)=>error.status===402 && error.message==='Fondos insuficientes'
    && !error.uncertain);
  assert.equal(calls,1);
});

test('P2: #2 crea suscripción sin monto, moneda ni Idempotency-Key', async t => {
  let sent:Record<string,unknown>|null=null;
  const {client}=await fixture(t,(request,response,body)=>{
    assert.equal(request.url,'/api/w/suscripciones');
    assert.equal(request.headers['idempotency-key'],undefined);
    sent=JSON.parse(body) as Record<string,unknown>;
    json(response,{success:true,data:{suscripcion_id:950,tenant_id:1301,
      servicio:'AlgoCredito',plan:'esencial',ciclo:'mensual',monto:12,
      moneda:'USD',estado:'activa',proximo_cobro:'2026-10-01'}});
  });
  await client.request({...context,operation:'CREATE_SUBSCRIPTION',body:{tenant_id:1301,
    plan:'esencial',ciclo:'mensual',fecha_primer_cobro:'2026-10-01',
    referencia_externa:randomUUID()}});
  assert.deepEqual(Object.keys(sent!).sort(),
    ['ciclo','fecha_primer_cobro','plan','referencia_externa','tenant_id']);
  assert.ok(!('monto' in sent!) && !('moneda' in sent!));
});

test('contrato #2 serializa cuatro planes y rechaza legacy sin tocar red', async t => {
  for (const plan of ['esencial','profesional','avanzado','empresarial'] as const) {
    let sent='';
    const {client}=await fixture(t,(_request,response,body)=>{
      sent=body;
      json(response,{success:true,data:{suscripcion_id:950,tenant_id:1301,
        servicio:'AlgoCredito',plan,ciclo:'mensual',monto:12,
        moneda:'USD',estado:'activa',proximo_cobro:'2026-10-01'}});
    });
    const referencia_externa=randomUUID();
    await client.request({...context,operation:'CREATE_SUBSCRIPTION',body:{tenant_id:1301,
      plan,ciclo:'mensual',fecha_primer_cobro:'2026-10-01',referencia_externa}});
    assert.equal(sent,JSON.stringify({tenant_id:1301,plan,ciclo:'mensual',
      fecha_primer_cobro:'2026-10-01',referencia_externa}));
    assert.doesNotMatch(sent,/monto|precio|moneda/);
  }
  const {client}=await fixture(t,()=>assert.fail('código inválido no debe llegar a red'));
  for (const plan of ['emprendedor','ENTERPRISE','desconocido']) {
    await assert.rejects(client.request({...context,operation:'CREATE_SUBSCRIPTION',body:{
      tenant_id:1301,plan,ciclo:'mensual',fecha_primer_cobro:'2026-10-01',
      referencia_externa:randomUUID()
    }}),(error:AlgoBackError)=>error.code==='ALGOBACK_BODY_INVALID');
  }
});

test('P2: #4 valida tarjeta enmascarada y pagos recientes sin aceptar PAN',async t=>{
  const {client}=await fixture(t,(_request,response)=>json(response,{success:true,data:{
    suscripcion_id:950,cliente:'Préstamos XYZ',estado:'activa',plan:'profesional',
    ciclo:'anual',monto:20,moneda:'USD',proximo_cobro:'2027-10-01',
    tarjeta_recurrente:'VISA ****5112',pagos_recientes:[{pago_id:300,
      fecha:'2026-09-01',monto:720,moneda:'DOP',estado:'completado'}]}}));
  const result=await client.request({...context,operation:'GET_SUBSCRIPTION',externalId:950});
  assert.equal(result.data.tarjeta_recurrente,'VISA ****5112');
  const bad=await fixture(t,(_request,response)=>json(response,{success:true,data:{
    suscripcion_id:950,estado:'activa',plan:'profesional',ciclo:'anual',monto:20,
    moneda:'USD',proximo_cobro:null,tarjeta_recurrente:'4111111111111111'}}));
  await assert.rejects(bad.client.request({...context,operation:'GET_SUBSCRIPTION',externalId:950}),
    (error:AlgoBackError)=>error.kind==='INVALID_RESPONSE');
});

test('P2: #5 y #10 envían solo contrato no monetario y exigen prorrateo null',async t=>{
  const seen:string[]=[];
  const {client}=await fixture(t,(request,response,body)=>{
    seen.push(body);
    if (request.url?.endsWith('/estado')) json(response,{success:true,data:{
      suscripcion_id:950,estado:'cancelada_pendiente'}});
    else json(response,{success:true,data:{suscripcion_id:950,plan:'empresarial',
      ciclo:'anual',aplicar:'proximo_ciclo',prorrateo:null}});
  });
  await client.request({...context,operation:'CHANGE_SUBSCRIPTION_STATE',externalId:950,
    body:{accion:'cancelar',motivo:'Solicitado por propietario'}});
  await client.request({...context,operation:'CHANGE_SUBSCRIPTION_PLAN',externalId:950,
    body:{plan:'empresarial',ciclo:'anual',aplicar:'proximo_ciclo'}});
  assert.ok(seen.every(body=>!body.includes('monto')&&!body.includes('precio')));
});

test('contrato #10 serializa cuatro destinos y rechaza legacy sin tocar red',async t=>{
  for (const plan of ['esencial','profesional','avanzado','empresarial'] as const) {
    let sent='';
    const {client}=await fixture(t,(_request,response,body)=>{
      sent=body;
      json(response,{success:true,data:{suscripcion_id:950,plan,ciclo:'anual',
        aplicar:'proximo_ciclo',prorrateo:null}});
    });
    await client.request({...context,operation:'CHANGE_SUBSCRIPTION_PLAN',externalId:950,
      body:{plan,ciclo:'anual',aplicar:'proximo_ciclo'}});
    assert.equal(sent,JSON.stringify({plan,ciclo:'anual',aplicar:'proximo_ciclo'}));
    assert.doesNotMatch(sent,/monto|precio|moneda/);
  }
  const {client}=await fixture(t,()=>assert.fail('código inválido no debe llegar a red'));
  for (const plan of ['emprendedor','ENTERPRISE','desconocido']) {
    await assert.rejects(client.request({...context,operation:'CHANGE_SUBSCRIPTION_PLAN',
      externalId:950,body:{plan,ciclo:'anual',aplicar:'inmediato'}}),
    (error:AlgoBackError)=>error.code==='ALGOBACK_BODY_INVALID');
  }
});

test('P2: POST #2 incierto o 409 no se reintenta',async t=>{
  for (const status of [409,503]) {
    let count=0; const {client}=await fixture(t,(_request,response)=>{
      count++; json(response,{},status);
    });
    await assert.rejects(client.request({...context,operation:'CREATE_SUBSCRIPTION',body:{
      tenant_id:1301,plan:'esencial',ciclo:'mensual',
      fecha_primer_cobro:'2026-10-01',referencia_externa:randomUUID()
    }}),(error:AlgoBackError)=>error.uncertain);
    assert.equal(count,1);
  }
});

test('P3: GET #21 firma la lectura de la tarjeta efectiva sin cuerpo ni persistencia',async t=>{
  const observed:{method:string;path:string;body:string;signature:string}[]=[];
  const body={success:true,data:{tenant_id:1301,tiene_tarjeta:true,apta_para_cobro:true,
    tarjeta:{metodo_pago_id:30,marca:'visa',ultimos_4:'5112',texto:'VISA ****5112',
      vence:'12/2028',vencida:false,predeterminada:false},tarjetas_activas:2}};
  const {client}=await fixture(t,(request,response,requestBody)=>{
    observed.push({method:request.method!,path:request.url!,body:requestBody,
      signature:String(request.headers['x-firma'])});
    json(response,body);
  });
  const result=await client.request({...context,operation:'GET_PAYMENT_METHOD',externalId:1301});
  assert.deepEqual(result,body);
  assert.deepEqual(observed.map(({method,path,body})=>({method,path,body})),[
    {method:'GET',path:'/api/w/clientes/1301/metodo-pago',body:''}
  ]);
  const hash=createHash('sha256').update('').digest('hex');
  assert.equal(observed[0]!.signature,createHmac('sha256',secret)
    .update(`GET\n/api/w/clientes/1301/metodo-pago\n${timestamp}\n${hash}`).digest('hex'));
});

test('P3: GET #21 rechaza datos inconsistentes o fuera del contrato',async t=>{
  const valid={success:true,data:{tenant_id:1301,tiene_tarjeta:true,apta_para_cobro:true,
    tarjeta:{metodo_pago_id:30,marca:'visa',ultimos_4:'5112',texto:'VISA ****5112',
      vence:'12/2028',vencida:false,predeterminada:true},tarjetas_activas:1}};
  for (const invalid of [
    {success:true,data:{...valid.data,tiene_tarjeta:false}},
    {success:true,data:{...valid.data,apta_para_cobro:false}},
    {success:true,data:{...valid.data,tarjeta:{...valid.data.tarjeta,vencida:null}}},
    {success:true,data:{...valid.data,tarjeta:{...valid.data.tarjeta,extra:'no contractual'}}}
  ]) {
    const {client}=await fixture(t,(_request,response)=>{json(response,invalid);});
    await assert.rejects(client.request({...context,operation:'GET_PAYMENT_METHOD',externalId:1301}),
      (error:AlgoBackError)=>error.code==='ALGOBACK_RESPONSE_INVALID');
  }
});

test('P3: #12 firma una sesión sin idempotencia y nunca expone secretos',async t=>{
  let requests=0;
  const {client,logs}=await fixture(t,(request,response,body)=>{
    requests++;
    assert.equal(request.url,'/api/w/sesiones-pago');
    assert.equal(request.headers['idempotency-key'],undefined);
    assert.deepEqual(JSON.parse(body),{tenant_id:1301,proposito:'agregar_tarjeta'});
    json(response,{success:true,data:{token:'sp_test_ephemeral_token_123456',
      expira_en:'2026-09-06T13:10:00Z'}});
  });
  const result=await client.request({...context,operation:'CREATE_PAYMENT_SESSION',
    body:{tenant_id:1301,proposito:'agregar_tarjeta'}});
  assert.equal(requests,1);
  assert.equal(result.data.token,'sp_test_ephemeral_token_123456');
  assert.ok(!JSON.stringify(logs).includes(result.data.token));
  assert.ok(!JSON.stringify(logs).includes(apiKey));
});

test('P3: #12 admite propósito de eliminación sin enviar datos de tarjeta',async t=>{
  const {client}=await fixture(t,(_request,response,body)=>{
    assert.deepEqual(JSON.parse(body),{tenant_id:1301,proposito:'eliminar_tarjeta'});
    json(response,{success:true,data:{token:'sp_test_ephemeral_token_123456',
      expira_en:'2026-09-06T13:10:00Z'}});
  });
  const result=await client.request({...context,operation:'CREATE_PAYMENT_SESSION',
    body:{tenant_id:1301,proposito:'eliminar_tarjeta'}});
  assert.equal(result.data.token,'sp_test_ephemeral_token_123456');
});

test('P3: #12 no reintenta timeout, 5xx ni respuesta inválida',async t=>{
  for (const mode of ['timeout','5xx','invalid'] as const) {
    let requests=0;
    const {client}=await fixture(t,(_request,response)=>{
      requests++;
      if (mode==='5xx') json(response,{},503);
      else if (mode==='invalid') json(response,{success:true,data:{token:'short'}});
    },{timeoutMs:mode==='timeout'?250:1000});
    await assert.rejects(client.request({...context,operation:'CREATE_PAYMENT_SESSION',
      body:{tenant_id:1301,proposito:'elegir_tarjeta'}}));
    assert.equal(requests,1,mode);
  }
});

test('P3: #12 rechaza PAN/CVC y propósito desconocido antes de red',async t=>{
  let requests=0;
  const {client}=await fixture(t,(_request,response)=>{requests++;json(response,{});});
  for (const body of [
    {tenant_id:1301,proposito:'agregar_tarjeta',cardNumber:'4111111111111111'},
    {tenant_id:1301,proposito:'agregar_tarjeta',cvc:'123'},
    {tenant_id:1301,proposito:'cobrar'}
  ]) await assert.rejects(client.request({...context,operation:'CREATE_PAYMENT_SESSION',body}));
  assert.equal(requests,0);
});

for(const mode of ['schema','json'] as const) test(`invalid cancellation: safe ${mode} diagnostic, no mutation replay`,async t=>{
  let calls=0;
  const {client,logs}=await fixture(t,(_request,response)=>{
    calls++;
    if(mode==='json') {response.writeHead(200,{'Content-Type':'text/html'});response.end('<html>synthetic-private-body</html>');}
    else json(response,{success:true,data:{suscripcion_id:'synthetic-private-id',estado:'synthetic-private-state'},'synthetic-private-key':'never-log'});
  });
  await assert.rejects(client.request({...context,operation:'CHANGE_SUBSCRIPTION_STATE',externalId:950,body:{accion:'cancelar'}}),
    (error:AlgoBackError)=>error.code==='ALGOBACK_RESPONSE_INVALID' && error.uncertain);
  assert.equal(calls,1);
  assert.equal(logs[0]?.responseDiagnostic?.reason,mode==='schema'?'SCHEMA_MISMATCH':'INVALID_JSON');
  assert.equal(logs[0]?.responseDiagnostic?.contentType,mode==='schema'?'JSON':'HTML');
  if(mode==='schema')assert.ok(logs[0]?.responseDiagnostic?.issues?.some(issue=>issue.path==='data.suscripcion_id' && issue.expected==='number' && issue.received==='string'));
  assert.ok(!JSON.stringify(logs).includes('synthetic-private'));
  assert.ok(!JSON.stringify(logs).includes(apiKey));assert.ok(!JSON.stringify(logs).includes(secret));
});
