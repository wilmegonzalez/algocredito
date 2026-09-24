import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCatalog, toInternalPlan } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import {
  EXTERNAL_PLAN_CODES,
  INCLUDED_FEATURES_BY_EXTERNAL_PLAN,
  MODULES_BY_EXTERNAL_PLAN
} from '../src/modules/subscriptions/plan-catalog.contract.js';
import { algoBackPlansContractFixture } from './fixtures/algoback-plans-contract.fixture.js';

/*
 * GET /api/w/planes: contrato centralizado de AlgoBack. AlgoCrédito se adapta
 * a él; nunca al revés. Todo lo que no cumpla el contrato exacto es una
 * respuesta inválida (fail-closed).
 */
const result = (value: unknown) => responseSchemas.GET_PLANS.safeParse(value);
const parse = (value: unknown) => result(value).success;
const mutated = (mutation: (value: any) => void) => {
  const value = algoBackPlansContractFixture() as any;
  mutation(value);
  return value;
};
const issues = (value: unknown) => {
  const parsed = result(value);
  return parsed.success ? [] : parsed.error.issues.map(issue => issue.message);
};

test('respuesta válida con los cuatro planes del contrato real', () => {
  const fixture = algoBackPlansContractFixture();
  assert.equal(parse(fixture), true);
  assert.deepEqual(fixture.data.map(plan => plan.codigo), EXTERNAL_PLAN_CODES);
  const normalized = normalizeCatalog(fixture.data);
  assert.equal(normalized.fingerprint.length, 64);
  assert.deepEqual(normalized.plans.map(plan => plan.externalPlanCode), EXTERNAL_PLAN_CODES);
  assert.deepEqual(normalized.plans.map(plan => plan.name), ['Esencial', 'Profesional', 'Avanzado', 'Empresarial']);
  assert.deepEqual(normalized.plans.map(plan => plan.priceMonthly), [12, 24, 39, 69]);
  assert.deepEqual(normalized.plans.map(plan => plan.priceYearly), [120, 240, 390, 690]);
  assert.deepEqual(normalized.plans.map(plan => plan.priceYearlyPerMonth), [10, 20, 32.5, 57.5]);
  assert.ok(normalized.plans.every(plan => plan.currency === 'USD'));
  assert.deepEqual(normalized.plans.map(plan => plan.enabledModules),
    EXTERNAL_PLAN_CODES.map(code => MODULES_BY_EXTERNAL_PLAN[code]));
  assert.deepEqual(
    normalized.plans.map(plan => [plan.maxUsers, plan.maxClients, plan.maxActiveLoans, plan.maxBranches, plan.maxLoanProducts]),
    [[2, 500, 500, 1, 3], [8, 5000, 5000, 5, 15], [20, 15000, 15000, 12, 40], [null, null, null, null, null]]
  );
});

test('el mapper traduce al modelo interno sin pedírselo a AlgoBack', () => {
  const [esencial, , , empresarial] = algoBackPlansContractFixture().data;
  assert.deepEqual(toInternalPlan(esencial!), {
    plan: 'esencial', nombre: 'Esencial', moneda: 'USD',
    precio_mensual: 12, precio_anual: 120, precio_anual_por_mes: 10,
    limites: { usuarios: 2, clientes: 500, prestamos_activos: 500, sucursales: 1, productos: 3 },
    incluye: INCLUDED_FEATURES_BY_EXTERNAL_PLAN.esencial,
    modulos: []
  });
  assert.deepEqual(toInternalPlan(empresarial!).limites, {
    usuarios: null, clientes: null, prestamos_activos: null, sucursales: null, productos: null
  });
});

test('límites null del plan empresarial son ilimitados; cero, negativos o ausentes no', () => {
  assert.equal(parse(algoBackPlansContractFixture()), true);
  for (const invalidValue of [0, -1, 1.5, '5', undefined]) {
    assert.equal(parse(mutated(value => { value.data[3].limites.users = invalidValue; })), false, String(invalidValue));
  }
  // null solo vale donde el contrato dice ilimitado.
  assert.deepEqual(issues(mutated(value => { value.data[0].limites.clients = null; })),
    ['ALGOBACK_PLAN_CONTRACT_MISMATCH']);
});

test('plan faltante, duplicado o de código desconocido rechaza el catálogo', () => {
  assert.equal(parse(mutated(value => { value.data.pop(); })), false, 'faltante');
  assert.deepEqual(issues(mutated(value => { value.data[3] = structuredClone(value.data[0]); })),
    ['ALGOBACK_CATALOG_INCOMPLETE'], 'duplicado');
  for (const code of ['ENTERPRISE', 'emprendedor', 'desconocido', 'Esencial']) {
    assert.equal(parse(mutated(value => { value.data[3].codigo = code; })), false, code);
  }
  assert.equal(parse(mutated(value => { value.data.push(structuredClone(value.data[0])); })), false, 'quinto plan');
});

test('precio o nombre distintos del contrato comercial se rechazan', () => {
  for (const mutation of [
    (value: any) => { value.data[0].precios.mensual = 20; },
    (value: any) => { value.data[1].precios.anual = 250; },
    (value: any) => { value.data[2].precios.equivalente_mensual_anual = 33; },
    (value: any) => { value.data[0].nombre = 'Starter'; }
  ]) {
    assert.deepEqual(issues(mutated(mutation)), ['ALGOBACK_PLAN_CONTRACT_MISMATCH']);
  }
  assert.equal(parse(mutated(value => { value.data[0].moneda = 'DOP'; })), false);
  assert.equal(parse(mutated(value => { value.data[0].precios.mensual = -12; })), false);
});

test('límites distintos del contrato comercial se rechazan', () => {
  for (const mutation of [
    (value: any) => { value.data[0].limites.users = 3; },
    (value: any) => { value.data[1].limites.activeLoans = 4000; },
    (value: any) => { value.data[2].limites.loanProducts = 41; },
    (value: any) => { value.data[3].limites.branches = 100; }
  ]) {
    assert.deepEqual(issues(mutated(mutation)), ['ALGOBACK_PLAN_CONTRACT_MISMATCH']);
  }
});

test('módulos distintos, duplicados, desconocidos o ausentes se rechazan', () => {
  assert.deepEqual(issues(mutated(value => { value.data[2].modulos = ['collections', 'portfolio', 'cash']; })),
    ['ALGOBACK_PLAN_MODULES_MISMATCH']);
  assert.deepEqual(issues(mutated(value => { value.data[0].modulos = ['cash']; })),
    ['ALGOBACK_PLAN_MODULES_MISMATCH']);
  assert.equal(parse(mutated(value => { value.data[1].modulos = ['collections', 'portfolio', 'cash', 'cash']; })), false);
  for (const module of ['cash ', 'Cash', 'caja', 'future-module']) {
    assert.equal(parse(mutated(value => { value.data[1].modulos = [module]; })), false, module);
  }
  assert.equal(parse(mutated(value => { delete value.data[1].modulos; })), false, 'sin modulos');
});

test('estructura inválida se rechaza', () => {
  for (const [label, value] of [
    ['data no es lista', { success: true, data: 'bad' }],
    ['success false', { ...algoBackPlansContractFixture(), success: false }],
    ['sin precios', mutated(value => { delete value.data[0].precios; })],
    ['precios plano', mutated(value => { value.data[0].precios = 12; })],
    ['sin limites', mutated(value => { delete value.data[0].limites; })],
    ['límite ausente', mutated(value => { delete value.data[0].limites.loanProducts; })],
    ['sin codigo', mutated(value => { delete value.data[0].codigo; })]
  ] as const) {
    assert.equal(parse(value), false, label);
  }
});

test('campos remotos inesperados se rechazan (schema estricto en todos los niveles)', () => {
  for (const [label, mutation] of [
    ['raíz', (value: any) => { value.meta = {}; }],
    ['plan', (value: any) => { value.data[0].descripcion = 'nuevo'; }],
    ['precios', (value: any) => { value.data[0].precios.trimestral = 30; }],
    ['limites', (value: any) => { value.data[0].limites.storage = 10; }]
  ] as const) {
    assert.equal(parse(mutated(mutation)), false, label);
  }
});

test('los campos del modelo interno no se aceptan ni se exigen a AlgoBack', () => {
  // El formato anterior, con los nombres internos de AlgoCrédito, ya no es el contrato.
  const legacy = {
    success: true,
    data: algoBackPlansContractFixture().data.map(plan => {
      const internal = toInternalPlan(plan);
      return { ...internal, incluye: [...internal.incluye] };
    })
  };
  assert.equal(parse(legacy), false);
  for (const field of ['plan', 'precio_mensual', 'precio_anual', 'precio_anual_por_mes', 'incluye']) {
    assert.equal(parse(mutated(value => { value.data[0][field] = field === 'incluye' ? [] : 1; })), false, field);
  }
  assert.equal(parse(mutated(value => { value.data[0].limites.usuarios = 2; })), false, 'límites en español');
});

test('#4 acepta únicamente los cuatro códigos externos definitivos', () => {
  const detail = (plan: string) => ({ success: true, data: {
    suscripcion_id: 1, estado: 'activa', plan, ciclo: 'mensual', monto: 12,
    moneda: 'USD', proximo_cobro: '2026-10-01'
  } });
  for (const plan of EXTERNAL_PLAN_CODES) {
    assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse(detail(plan)).success, true, plan);
  }
  for (const plan of ['emprendedor', 'STARTER', 'PRO', 'BUSINESS', 'ENTERPRISE']) {
    assert.equal(responseSchemas.GET_SUBSCRIPTION.safeParse(detail(plan)).success, false, plan);
  }
});
