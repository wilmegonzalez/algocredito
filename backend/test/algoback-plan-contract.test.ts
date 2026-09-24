import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCatalog, toInternalPlan } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import {
  EXTERNAL_PLAN_CODES,
  INCLUDED_FEATURES_BY_EXTERNAL_PLAN,
  MODULES_BY_EXTERNAL_PLAN
} from '../src/modules/subscriptions/plan-catalog.contract.js';
import {
  algoBackPlansContractFixture,
  algoBackPlansCurrentResponseFixture
} from './fixtures/algoback-plans-contract.fixture.js';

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

const actual = (mutation: (value: any) => void) => {
  const value = algoBackPlansCurrentResponseFixture() as any;
  mutation(value);
  return value;
};

test('acepta la respuesta real actual de AlgoBack con los alias de compatibilidad', () => {
  const real = algoBackPlansCurrentResponseFixture();
  assert.equal(parse(real), true, JSON.stringify(issues(real)));
  // Los alias son opcionales: el contrato canónico solo sigue siendo válido.
  assert.equal(parse(algoBackPlansContractFixture()), true);
  // Y cada alias por separado también.
  for (const field of ['plan', 'precio_mensual', 'precio_anual_por_mes', 'incluye']) {
    assert.equal(parse(mutated(value => {
      value.data[0][field] = (real.data[0] as any)[field];
    })), true, field);
  }
});

test('el mapper ignora los alias y conserva el modelo interno esperado', () => {
  const canonico = normalizeCatalog(algoBackPlansContractFixture().data);
  const real = normalizeCatalog(algoBackPlansCurrentResponseFixture().data as never);
  // Mismo modelo y misma huella: los alias no cambian nada de lo proyectado.
  assert.deepEqual(real, canonico);
  assert.deepEqual(toInternalPlan(algoBackPlansCurrentResponseFixture().data[1] as never), {
    plan: 'profesional', nombre: 'Profesional', moneda: 'USD',
    precio_mensual: 24, precio_anual: 240, precio_anual_por_mes: 20,
    limites: { usuarios: 8, clientes: 5000, prestamos_activos: 5000, sucursales: 5, productos: 15 },
    incluye: INCLUDED_FEATURES_BY_EXTERNAL_PLAN.profesional,
    modulos: ['collections', 'portfolio', 'cash']
  });
  // `incluye` vacío de AlgoBack no deja la pantalla sin textos: se usan los de AlgoCrédito.
  assert.ok(real.plans.every(plan => plan.includedFeatures.length > 0));
});

test('alias incoherentes con el contrato canónico invalidan la respuesta', () => {
  for (const [label, mutation] of [
    ['plan != codigo', (value: any) => { value.data[0].plan = 'profesional'; }],
    ['precio_mensual != precios.mensual', (value: any) => { value.data[1].precio_mensual = 25; }],
    ['precio_anual_por_mes != equivalente', (value: any) => { value.data[2].precio_anual_por_mes = 39; }]
  ] as const) {
    assert.deepEqual(issues(actual(mutation)), ['ALGOBACK_PLAN_ALIAS_MISMATCH'], label);
  }
  // Coherentes entre sí pero distintos del contrato comercial: sigue siendo inválido.
  assert.equal(parse(actual(value => {
    value.data[0].precios.mensual = 20; value.data[0].precio_mensual = 20;
  })), false);
  // Tipos incorrectos en los alias.
  for (const mutation of [
    (value: any) => { value.data[0].plan = 'ENTERPRISE'; },
    (value: any) => { value.data[0].precio_mensual = '12'; },
    (value: any) => { value.data[0].precio_anual_por_mes = -10; }
  ]) {
    assert.equal(parse(actual(mutation)), false);
  }
});

test('incluye es un array de textos válido y nunca autoriza', () => {
  assert.equal(parse(actual(value => { value.data[0].incluye = ['Clientes y préstamos', 'Pagos'] })), true);
  for (const [label, invalid] of [
    ['no es array', 'Clientes'],
    ['elemento vacío', ['']],
    ['elemento no texto', [1]],
    ['texto demasiado largo', ['x'.repeat(201)]],
    ['demasiados elementos', Array.from({ length: 41 }, (_, index) => `t${index}`)]
  ] as const) {
    assert.equal(parse(actual(value => { value.data[0].incluye = invalid; })), false, label);
  }
  // Un `incluye` que promete módulos no concede ninguno.
  const promete = actual(value => { value.data[0].incluye = ['Contabilidad', 'Caja y conciliación'] });
  assert.equal(parse(promete), true);
  assert.deepEqual(normalizeCatalog(promete.data).plans[0]!.enabledModules, []);
});

test('campos realmente desconocidos siguen rechazándose junto a los alias', () => {
  for (const [label, mutation] of [
    ['precio_anual (no publicado)', (value: any) => { value.data[0].precio_anual = 120; }],
    ['limites en español', (value: any) => { value.data[0].limites.usuarios = 2; }],
    ['campo nuevo en el plan', (value: any) => { value.data[0].descripcion = 'x'; }],
    ['campo nuevo en precios', (value: any) => { value.data[0].precios.trimestral = 30; }]
  ] as const) {
    assert.equal(parse(actual(mutation)), false, label);
  }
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
