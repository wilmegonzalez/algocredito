import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCatalog } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import { EXTERNAL_PLAN_CODES, MODULES_BY_EXTERNAL_PLAN } from '../src/modules/subscriptions/plan-catalog.contract.js';
import { algoBackPlansContractFixture } from './fixtures/algoback-plans-contract.fixture.js';

const parse = (value: unknown) => responseSchemas.GET_PLANS.safeParse(value).success;

test('GET /api/w/planes cumple contrato definitivo exacto', () => {
  const fixture = algoBackPlansContractFixture();
  assert.equal(parse(fixture), true);
  assert.deepEqual(fixture.data.map(plan => plan.plan), EXTERNAL_PLAN_CODES);
  assert.deepEqual(fixture.data.map(plan => plan.nombre), ['Esencial','Profesional','Avanzado','Empresarial']);
  assert.deepEqual(fixture.data.map(plan => plan.precio_mensual), [12,24,39,69]);
  assert.deepEqual(fixture.data.map(plan => plan.precio_anual), [120,240,390,690]);
  assert.deepEqual(fixture.data.map(plan => plan.precio_anual_por_mes), [10,20,32.5,57.5]);
  assert.ok(fixture.data.every(plan => plan.moneda === 'USD'));
  assert.deepEqual(fixture.data.map(plan => plan.modulos), EXTERNAL_PLAN_CODES.map(code => MODULES_BY_EXTERNAL_PLAN[code]));
  assert.deepEqual(fixture.data[3].limites, {
    usuarios:null,clientes:null,prestamos_activos:null,sucursales:null,productos:null
  });
  const normalized = normalizeCatalog(fixture.data);
  assert.deepEqual(normalized.plans.map(plan => plan.priceYearly), [120,240,390,690]);
});

test('null significa ilimitado; missing, cero y negativos son inválidos', () => {
  const valid = algoBackPlansContractFixture();
  assert.equal(parse(valid), true);
  for (const invalidValue of [0,-1,undefined]) {
    const invalid = algoBackPlansContractFixture() as any;
    invalid.data[3].limites.usuarios = invalidValue;
    assert.equal(parse(invalid), false);
  }
});

test('planes, módulos, moneda y campos contractuales fallan cerrado', () => {
  for (const module of ['cash ','Cash','caja']) {
    const invalid = algoBackPlansContractFixture() as any;
    invalid.data[1].modulos = [module];
    assert.equal(parse(invalid), false);
  }
  for (const plan of ['ENTERPRISE','emprendedor','desconocido']) {
    const invalid = algoBackPlansContractFixture() as any;
    invalid.data[3].plan = plan;
    assert.equal(parse(invalid), false);
  }
  for (const mutation of [
    (value:any) => { delete value.data[0].precio_anual; },
    (value:any) => { value.data[0].moneda='DOP'; },
    (value:any) => { value.data[0].nombre='Starter'; },
    (value:any) => { value.data[0].precio_mensual=20; }
  ]) {
    const invalid=algoBackPlansContractFixture() as any;
    mutation(invalid);
    assert.equal(parse(invalid),false);
  }
});

test('incluye es visual; no concede módulos y fallback usa solo plan', () => {
  const fixture=algoBackPlansContractFixture() as any;
  fixture.data[0].incluye=['Caja','Contabilidad','Todo Empresarial'];
  delete fixture.data[0].modulos;
  delete fixture.data[1].modulos;
  delete fixture.data[2].modulos;
  delete fixture.data[3].modulos;
  assert.equal(parse(fixture),true);
  const normalized=normalizeCatalog(fixture.data);
  assert.deepEqual(normalized.plans.map(plan=>plan.enabledModules),
    EXTERNAL_PLAN_CODES.map(code=>MODULES_BY_EXTERNAL_PLAN[code]));
});

test('modulos contractual debe coincidir exactamente con matriz del plan', () => {
  const missing=algoBackPlansContractFixture() as any;
  missing.data[2].modulos=['collections','portfolio','cash'];
  assert.equal(parse(missing),false);
  const duplicate=algoBackPlansContractFixture() as any;
  duplicate.data[1].modulos=['collections','portfolio','cash','cash'];
  assert.equal(parse(duplicate),false);
});

test('#4 acepta únicamente los cuatro códigos externos definitivos', () => {
  const detail=(plan:string)=>({success:true,data:{
    suscripcion_id:1,estado:'activa',plan,ciclo:'mensual',monto:12,
    moneda:'USD',proximo_cobro:'2026-10-01'
  }});
  for (const plan of EXTERNAL_PLAN_CODES) {
    assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse(detail(plan)).success,true,plan);
  }
  for (const plan of ['emprendedor','STARTER','PRO','BUSINESS','ENTERPRISE']) {
    assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse(detail(plan)).success,false,plan);
  }
});
