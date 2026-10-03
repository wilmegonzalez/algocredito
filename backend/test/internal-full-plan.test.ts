import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { normalizeCatalog } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import { responseSchemas, createSubscriptionSchema, changeSubscriptionPlanSchema } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import { catalogPlansResponse } from '../src/modules/platform/platform.service.js';
import { algoBackInternalFullCatalogFixture } from './fixtures/algoback-plans-contract.fixture.js';

test('catálogo S2S acepta FULL gratuito; catálogo público y refresco lo excluyen',()=>{
  const remote=responseSchemas.GET_PLANS.parse(algoBackInternalFullCatalogFixture());
  const plans=normalizeCatalog(remote.data).plans.map(plan=>({...plan,localPlanId:randomUUID(),
    localPlanCode:plan.externalPlanCode.toUpperCase(),catalogFingerprint:'a'.repeat(64),fetchedAt:new Date().toISOString()}));
  const internal=plans.find(plan=>plan.externalPlanCode==='internal_full')!;
  assert.deepEqual(internal.enabledModules,plans.find(plan=>plan.externalPlanCode==='empresarial')!.enabledModules);
  assert.equal(internal.priceMonthly,0);
  assert.deepEqual([internal.maxUsers,internal.maxClients,internal.maxActiveLoans,internal.maxBranches,internal.maxLoanProducts],Array(5).fill(null));
  const publicPlans=catalogPlansResponse({plans,freshness:'FRESH',fingerprint:null,lastSuccessAt:null});
  assert.equal(publicPlans.length,4);
  assert.ok(publicPlans.every(plan=>plan.externalPlanCode!=='internal_full'));
});

test('FULL exige cero, todos los módulos y límites ilimitados; no permite planes comerciales gratis',()=>{
  const valid=algoBackInternalFullCatalogFixture();
  for (const mutation of [
    (plan:any)=>{plan.precios.mensual=1;},
    (plan:any)=>{plan.modulos.pop();},
    (plan:any)=>{plan.limites.users=1;}
  ]) {
    const invalid=structuredClone(valid);mutation(invalid.data[4]);
    assert.equal(responseSchemas.GET_PLANS.safeParse(invalid).success,false);
  }
  const commercial=structuredClone(valid);commercial.data[3]!.precios={mensual:0,anual:0,equivalente_mensual_anual:0};
  assert.equal(responseSchemas.GET_PLANS.safeParse(commercial).success,false);
});

test('detalle interno es una suscripción real sin próximo cobro; comandos comerciales rechazan el código',async()=>{
  const data={suscripcion_id:123,tenant_id:456,plan:'internal_full',estado:'activa',ciclo:'mensual',
    monto:0,moneda:'USD',proximo_cobro:null};
  assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse({success:true,data}).success,true);
  for (const patch of [{monto:1},{proximo_cobro:'2026-11-01'}]) {
    assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse({success:true,data:{...data,...patch}}).success,false);
  }
  const body={tenant_id:456,plan:'internal_full',ciclo:'mensual',fecha_primer_cobro:'2026-11-01',referencia_externa:randomUUID()};
  assert.equal(createSubscriptionSchema.safeParse(body).success,false);
  assert.equal(changeSubscriptionPlanSchema.safeParse({plan:'internal_full',ciclo:'mensual',aplicar:'inmediato'}).success,false);
  let traffic=0;
  const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_test_key_145',
    secret:'synthetic_hmac_secret_for_tests_only_145',timeoutMs:100,maxRetries:0,backoffMs:1},
    {fetch:async()=>{traffic++;return Response.json({});},log:()=>{}});
  await assert.rejects(client.request({operation:'CREATE_SUBSCRIPTION',tenantId:randomUUID(),correlationId:randomUUID(),body}));
  assert.equal(traffic,0);
});
