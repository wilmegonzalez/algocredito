import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {responseSchemas,createSubscriptionSchema} from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import {AlgoBackClient} from '../src/modules/subscriptions/algoback/algoback.client.js';
import {AlgoBackError} from '../src/modules/subscriptions/algoback/algoback.errors.js';
const context={tenantId:randomUUID(),correlationId:randomUUID()};
const data={suscripcion_id:99001,tenant_id:99002,plan:'esencial',ciclo:'anual',monto:12,monto_ciclo:120,
  moneda:'USD',estado:'activa',proximo_cobro:'2099-10-14',reutilizada:true,
  cobro:{resultado:'aprobado',pago_id:99003,monto:8496,moneda:'DOP',codigo_resultado:'00'}};
const body={tenant_id:99002,plan:'esencial',ciclo:'anual',cobrar_ahora:true,referencia_externa:randomUUID()};
test('updated #2: atomic request, exact cycle price and reusable identity without servicio',()=>{
  assert.equal(createSubscriptionSchema.safeParse(body).success,true);
  const parsed=responseSchemas.CREATE_SUBSCRIPTION.parse({success:true,data});
  assert.equal(parsed.data.monto_ciclo,120);assert.equal(parsed.data.reutilizada,true);
  assert.equal(parsed.data.cobro?.resultado,'aprobado');
});
test('updated #4: current signup payment is retained independently of historical payments',()=>{
  const parsed=responseSchemas.GET_SUBSCRIPTION.parse({success:true,data:{...data,alta_pagada:false}});
  assert.equal(parsed.data.alta_pagada,false);assert.equal(parsed.data.monto_ciclo,120);
});
test('updated #10: provider proration without invented aplicar echo',()=>{
  const parsed=responseSchemas.CHANGE_SUBSCRIPTION_PLAN.parse({success:true,data:{suscripcion_id:99001,
    plan:'profesional',ciclo:'anual',monto:20,moneda:'USD',prorrateo:{cargo:8,detalle:'Cambio inmediato'}}});
  assert.deepEqual(parsed.data.prorrateo,{cargo:8,detalle:'Cambio inmediato'});
});
test('updated #2: durable route-specific key and no fallback charge',async()=>{
  const key=randomUUID();let calls=0;
  const client=new AlgoBackClient({baseUrl:'https://simulator.invalid',apiKey:'synthetic_contract_key_0001',
    secret:'synthetic-contract-secret-never-production-0001',timeoutMs:130000,maxRetries:0,backoffMs:1},
    {log:()=>{},fetch:async(url,init)=>{calls++;assert.equal(new URL(String(url)).pathname,'/api/w/suscripciones');
      assert.equal(new Headers(init?.headers).get('Idempotency-Key'),key);return Response.json({success:true,data},{status:201});}});
  await client.request({...context,operation:'CREATE_SUBSCRIPTION',body,idempotencyKey:key,beforeAttempt:async()=>{}});
  assert.equal(calls,1);
});
for(const [status,code,uncertain] of [[402,'COBRO_DECLINADO',false],[402,'PLATAFORMA',false],
  [402,'RESULTADO_DESCONOCIDO',true],[409,'COBRO_EN_CURSO',true],[409,'PAGO_SIN_ACTIVAR',true],
  [409,'SIN_TARJETA',false],[409,'TARJETA_VENCIDA',false]] as const)
  test(`updated #2: ${code} exact classification, no automatic repeated charge`,async()=>{
    let calls=0;
    const client=new AlgoBackClient({baseUrl:'https://simulator.invalid',apiKey:'synthetic_contract_key_0001',
      secret:'synthetic-contract-secret-never-production-0001',timeoutMs:130000,maxRetries:2,backoffMs:1},
      {log:()=>{},fetch:async()=>{calls++;return Response.json({success:false,code},{status});}});
    await assert.rejects(client.request({...context,operation:'CREATE_SUBSCRIPTION',body,
      idempotencyKey:randomUUID(),beforeAttempt:async()=>{}}),error=>{
      assert.ok(error instanceof AlgoBackError);assert.equal(error.code,code);assert.equal(error.uncertain,uncertain);return true;});
    assert.equal(calls,1);
  });

test('paid signup timeout permits two minutes and ends at 130 seconds without a second key',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let began!:()=>void;const started=new Promise<void>(resolve=>{began=resolve;});let aborted=false,calls=0;
  const client=new AlgoBackClient({baseUrl:'https://simulator.invalid',apiKey:'synthetic_contract_key_0001',
    secret:'synthetic-contract-secret-never-production-0001',timeoutMs:130000,maxRetries:0,backoffMs:1},
    {log:()=>{},fetch:async(_url,init)=>{calls++;began();return new Promise<Response>((_resolve,reject)=>{
      init?.signal?.addEventListener('abort',()=>{aborted=true;reject(new Error('simulated timeout'));});});}});
  const pending=client.request({...context,operation:'CREATE_SUBSCRIPTION',body,idempotencyKey:randomUUID(),beforeAttempt:async()=>{}});
  const rejected=assert.rejects(pending,error=>{assert.ok(error instanceof AlgoBackError);assert.equal(error.code,'ALGOBACK_TIMEOUT');assert.equal(error.uncertain,true);return true;});
  await started;t.mock.timers.tick(120000);assert.equal(aborted,false);t.mock.timers.tick(10000);await rejected;assert.equal(calls,1);
});

test('atomic #2 cannot declare approval from HTTP200 or from a missing payment ID',async()=>{
  assert.equal(responseSchemas.CREATE_SUBSCRIPTION.safeParse({success:true,data:{...data,cobro:{resultado:'aprobado'}}}).success,false);
  const client=new AlgoBackClient({baseUrl:'https://simulator.invalid',apiKey:'synthetic_contract_key_0001',secret:'synthetic-contract-secret-never-production-0001',timeoutMs:130000,maxRetries:0,backoffMs:1},
    {log:()=>{},fetch:async()=>Response.json({success:true,data},{status:200})});
  await assert.rejects(client.request({...context,operation:'CREATE_SUBSCRIPTION',body,idempotencyKey:randomUUID(),beforeAttempt:async()=>{}}),error=>{
    assert.ok(error instanceof AlgoBackError);assert.equal(error.uncertain,true);return true;});
});
