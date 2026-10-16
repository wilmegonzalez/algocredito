import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeCatalog } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import {
  catalogLeaseMilliseconds,
  catalogFreshness,
  entitlementAllowsWrites,
  entitlementFreshness
} from '../src/modules/subscriptions/algoback/algoback-catalog.service.js';
import type { EntitlementSnapshot } from '../src/modules/subscriptions/algoback/algoback-catalog.types.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import { algoBackPlansContractFixture } from './fixtures/algoback-plans-contract.fixture.js';

const remote = algoBackPlansContractFixture().data;

test('catálogo se normaliza sin inventar precios, límites ni módulos', () => {
  const result=normalizeCatalog(remote);
  assert.equal(result.fingerprint.length,64);
  assert.deepEqual(result.plans.map(plan => plan.priceMonthly),[12,24,39,69]);
  assert.equal(result.plans[0]!.maxClients,500);
  assert.deepEqual(result.plans[0]!.enabledModules,[]);
  assert.deepEqual(result.plans[1]!.enabledModules,['collections','portfolio','cash']);
  assert.deepEqual(result.plans[2]!.enabledModules,[
    'collections','portfolio','cash','accounting','employees','payroll'
  ]);
  assert.deepEqual(result.plans[3]!.enabledModules,result.plans[2]!.enabledModules);
});

test('catálogo incompleto o duplicado es respuesta inválida', () => {
  assert.throws(() => normalizeCatalog(remote.slice(0,2)));
  assert.throws(() => normalizeCatalog([remote[0],remote[0],remote[2],remote[3]]));
});

test('incluye es texto de AlgoCrédito, no autoriza, y modulos desconocido rechaza respuesta', () => {
  // Los textos los pone el mapper; el `incluye` remoto se valida y se ignora.
  const result=normalizeCatalog(remote);
  assert.ok(result.plans[0]!.includedFeatures.length>0);
  assert.deepEqual(result.plans[0]!.enabledModules,[]);
  const conIncluye=structuredClone(remote) as any[];
  conIncluye[0].incluye=['Contabilidad','Caja y conciliación'];
  assert.equal(responseSchemas.GET_PLANS.safeParse({success:true,data:conIncluye}).success,true);
  assert.deepEqual(normalizeCatalog(conIncluye as never).plans[0]!.enabledModules,[]);
  assert.deepEqual(normalizeCatalog(conIncluye as never).plans[0]!.includedFeatures,
    result.plans[0]!.includedFeatures);
  const invalid=structuredClone(remote) as any[];
  invalid[1].modulos=['future-module'];
  assert.equal(responseSchemas.GET_PLANS.safeParse({success:true,data:invalid}).success,false);
});

test('fresh, stale y ausente tienen semántica explícita', () => {
  const now=Date.parse('2026-09-08T12:00:00Z');
  assert.equal(catalogFreshness(null,0,now,1000),'ABSENT');
  assert.equal(catalogFreshness('2026-09-08T11:59:59.500Z',4,now,1000),'FRESH');
  assert.equal(catalogFreshness('2026-09-08T11:59:58Z',4,now,1000),'STALE');
});

test('el lease cubre timeout, retries, backoff y margen de persistencia', () => {
  assert.equal(catalogLeaseMilliseconds(10_000,2,500),36_500);
  assert.equal(catalogLeaseMilliseconds(60_000,5,30_000),635_000);
});

test('entitlement stale confirmado sigue operativo; expirado o suspendido no escribe', () => {
  const now=Date.parse('2026-09-08T12:00:00Z');
  const base={confirmedAt:'2026-09-08T11:59:58Z',externalStatus:'activa',nextBillingOn:'2026-09-30'} as EntitlementSnapshot;
  assert.equal(entitlementFreshness(base.confirmedAt,now,1000,5000),'STALE');
  assert.equal(entitlementAllowsWrites(base,now),true);
  assert.equal(entitlementAllowsWrites({...base,externalStatus:'suspendida'},now),false);
  assert.equal(entitlementFreshness('2026-09-08T11:59:50Z',now,1000,5000),'EXPIRED');
});

test('gracia remota conserva ACTIVE con fecha vencida; estados terminales o evidencia caducada retiran escritura', () => {
  const now=Date.parse('2026-10-30T12:00:00Z');
  const paidState={confirmedAt:new Date(now).toISOString(),externalStatus:'activa',nextBillingOn:'2026-10-25'} as EntitlementSnapshot;
  assert.equal(entitlementAllowsWrites(paidState,now),true);
  for(const externalStatus of ['expirada','cancelada','suspendida','vencida'] as const)
    assert.equal(entitlementAllowsWrites({...paidState,externalStatus},now),false);
  assert.equal(entitlementAllowsWrites({...paidState,confirmedAt:'2026-10-01T00:00:00Z'},now),false);
  assert.equal(entitlementAllowsWrites({...paidState,externalStatus:'cancelada_pendiente',nextBillingOn:'2026-11-01'},now),true);
  assert.equal(entitlementAllowsWrites({...paidState,externalStatus:'cancelada_pendiente'},now),false);
});

test('los cinco recursos se validan en backend y el frontend no es autoridad', () => {
  const sources = [
    '../src/modules/users/users.service.ts',
    '../src/modules/customers/customers.service.ts',
    '../src/modules/branches/branches.service.ts',
    '../src/modules/products/products.service.ts'
  ].map(path => readFileSync(new URL(path,import.meta.url),'utf8'));
  for (const source of sources) assert.match(source,/evaluatePlanResource\(/);
  const loans=readFileSync(new URL('../src/modules/loans/loans.service.ts',import.meta.url),'utf8');
  assert.match(loans,/getEffectiveEntitlements\(client, auth\.tenantId\)/);
  assert.match(loans,/can_write: effective\.canWrite/);
  const auth=readFileSync(new URL('../src/modules/auth/auth-flow.service.ts',import.meta.url),'utf8');
  assert.match(auth,/limit: subscription\.entitlements\.limits\.users/);
});

test('ningún HTTP remoto ocurre dentro de la transacción que toma locks', () => {
  const middleware=readFileSync(
    new URL('../src/modules/subscriptions/subscription.middleware.ts',import.meta.url),'utf8'
  );
  assert.match(middleware,/refreshIfNeeded\([\s\S]{0,500}withTenant\(/);
  const service=readFileSync(
    new URL('../src/modules/subscriptions/subscriptions.service.ts',import.meta.url),'utf8'
  );
  assert.match(service,/refreshIfNeeded\([\s\S]{0,500}repository\.withTenant\(/);
  const persistence=readFileSync(
    new URL('../src/modules/subscriptions/algoback/algoback-catalog.repository.ts',import.meta.url),'utf8'
  );
  assert.doesNotMatch(persistence,/\.request\(/);
});

test('/api/plans conserva LOCAL y proyecta AlgoBack sin secretos', () => {
  const source=readFileSync(
    new URL('../src/modules/platform/platform.service.ts',import.meta.url),'utf8'
  );
  assert.match(source,/SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK'/);
  assert.match(source,/new AlgoBackCatalogService\(\)\.get/);
  assert.match(source,/FROM plans WHERE is_active = true AND is_listed = true/);
  assert.doesNotMatch(source,/ALGOBACK_BILLING_(?:API_KEY|HMAC_SECRET)/);
});
