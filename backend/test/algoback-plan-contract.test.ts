import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeCatalog, toInternalPlan } from '../src/modules/subscriptions/algoback/algoback-catalog.mapper.js';
import { responseSchemas } from '../src/modules/subscriptions/algoback/algoback.schemas.js';
import {
  EXTERNAL_PLAN_CODES,
  DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN,
  INCLUDED_FEATURES_BY_EXTERNAL_PLAN
} from '../src/modules/subscriptions/plan-catalog.contract.js';
import {
  algoBackPlansContractFixture,
  algoBackPlansCurrentResponseFixture
} from './fixtures/algoback-plans-contract.fixture.js';

/*
 * GET /api/w/planes: contrato centralizado de AlgoBack. AlgoCrédito se adapta
 * a él; nunca al revés. La forma es estricta (fail-closed), pero los valores
 * comerciales (nombre, precios, límites, módulos por plan) son de AlgoBack y
 * se aceptan tal como vengan.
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
    EXTERNAL_PLAN_CODES.map(code => DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN[code]));
  assert.deepEqual(
    normalized.plans.map(plan => [plan.maxUsers, plan.maxClients, plan.maxActiveLoans, plan.maxBranches, plan.maxLoanProducts]),
    [[2, 500, 500, 1, 3], [8, 5000, 5000, 5, 15], [20, 15000, 15000, 12, 40], [null, null, null, null, null]]
  );
});

test('acepta_sin_rnc viene de AlgoBack y debe ser booleano en cada plan', () => {
  assert.equal(parse(mutated(value => { value.data[0].acepta_sin_rnc = false; })), true);
  assert.equal(parse(mutated(value => { value.data[0].acepta_sin_rnc = 'true'; })), false);
  assert.equal(parse(mutated(value => { delete value.data[0].acepta_sin_rnc; })), false);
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

test('límites null son ilimitados en cualquier plan; cero, negativos o ausentes no', () => {
  assert.equal(parse(algoBackPlansContractFixture()), true);
  for (const invalidValue of [0, -1, 1.5, '5', undefined]) {
    assert.equal(parse(mutated(value => { value.data[3].limites.users = invalidValue; })), false, String(invalidValue));
  }
  // Que un plan sea ilimitado lo decide AlgoBack, no AlgoCrédito.
  assert.equal(parse(mutated(value => { value.data[0].limites.clients = null; })), true);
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

test('Esencial puede bajar de 12 a 10 al mes sin ALGOBACK_RESPONSE_INVALID', () => {
  const cambiado = mutated(value => {
    value.data[0].precios = { mensual: 10, anual: 96, equivalente_mensual_anual: 8 };
  });
  assert.deepEqual(issues(cambiado), []);
  const plan = normalizeCatalog(responseSchemas.GET_PLANS.parse(cambiado).data).plans[0]!;
  assert.deepEqual([plan.priceMonthly, plan.priceYearly, plan.priceYearlyPerMonth], [10, 96, 8]);
});

test('Esencial 10 al mes y 100 al año: el equivalente redondeado (8,33) es válido', () => {
  const cambiado = mutated(value => {
    value.data[0].precios = { mensual: 10, anual: 100, equivalente_mensual_anual: 8.33 };
    value.data[3].precios = { mensual: 70, anual: 700, equivalente_mensual_anual: 58.33 };
  });
  assert.deepEqual(issues(cambiado), []);
  const plan = normalizeCatalog(responseSchemas.GET_PLANS.parse(cambiado).data).plans[0]!;
  assert.deepEqual([plan.priceMonthly, plan.priceYearly, plan.priceYearlyPerMonth], [10, 100, 8.33]);
});

test('coherencia de precios = schema 137: equivalente = round(anual / 12, 2) y ≤ mensual', () => {
  const precios = (mensual: unknown, anual: unknown, equivalente: unknown) => issues(mutated(value => {
    value.data[1].precios = { mensual, anual, equivalente_mensual_anual: equivalente };
  }));
  for (const [mensual, anual, equivalente] of [
    [12, 120, 10], [10, 100, 8.33], [39, 390, 32.50], [24, 240, 20], [69, 690, 57.5],
    // Céntimos en la frontera del redondeo (half up, igual que numeric de PostgreSQL).
    [1, 0.06, 0.01], [1, 0.18, 0.02], [10, 99.99, 8.33], [10, 100.01, 8.33]
  ] as const) {
    assert.deepEqual(precios(mensual, anual, equivalente), [], `${mensual}/${anual}/${equivalente}`);
  }
  for (const [mensual, anual, equivalente] of [
    [10, 100, 8.32], [10, 100, 8.34], [12, 120, 10.01], [39, 390, 32.49],
    // equivalente > mensual
    [8, 100, 8.33], [10, 126, 10.5]
  ] as const) {
    assert.deepEqual(precios(mensual, anual, equivalente), ['ALGOBACK_PLAN_PRICES_INCOHERENT'],
      `${mensual}/${anual}/${equivalente}`);
  }
  for (const [mensual, anual, equivalente] of [
    [0, 120, 10], [12, 0, 10], [12, 120, 0], [-12, 120, 10], [12, -120, 10], [12, 120, -10],
    [10.001, 100, 8.33], [10, 100.005, 8.33], [10, 100, 8.333]
  ] as const) {
    assert.notDeepEqual(precios(mensual, anual, equivalente), [], `${mensual}/${anual}/${equivalente}`);
  }
});

test('precio anual y nombre comercial los decide AlgoBack', () => {
  for (const mutation of [
    (value: any) => { value.data[1].precios.anual = 216; value.data[1].precios.equivalente_mensual_anual = 18; },
    (value: any) => { value.data[2].precios = { mensual: 45, anual: 450, equivalente_mensual_anual: 37.5 }; },
    (value: any) => { value.data[3].precios.mensual = 99.99; },
    (value: any) => { value.data[0].nombre = 'Starter'; }
  ]) {
    const value = mutated(mutation);
    assert.deepEqual(issues(value), []);
  }
  const renombrado = mutated(value => { value.data[0].nombre = 'Básico'; });
  assert.equal(normalizeCatalog(responseSchemas.GET_PLANS.parse(renombrado).data).plans[0]!.name, 'Básico');
});

test('los límites los decide AlgoBack', () => {
  const value = mutated(value => {
    value.data[0].limites.users = 3;
    value.data[1].limites.activeLoans = 4000;
    value.data[2].limites.loanProducts = 41;
    value.data[3].limites.branches = 100;
  });
  assert.deepEqual(issues(value), []);
  const plans = normalizeCatalog(responseSchemas.GET_PLANS.parse(value).data).plans;
  assert.deepEqual([plans[0]!.maxUsers, plans[1]!.maxActiveLoans, plans[2]!.maxLoanProducts, plans[3]!.maxBranches],
    [3, 4000, 41, 100]);
});

test('AlgoBack puede mover módulos entre planes; duplicados, desconocidos o ausentes se rechazan', () => {
  const movido = mutated(value => {
    value.data[0].modulos = ['accounting'];
    value.data[2].modulos = ['collections', 'portfolio', 'cash'];
  });
  assert.deepEqual(issues(movido), []);
  const plans = normalizeCatalog(responseSchemas.GET_PLANS.parse(movido).data).plans;
  assert.deepEqual(plans[0]!.enabledModules, ['accounting']);
  assert.deepEqual(plans[2]!.enabledModules, ['collections', 'portfolio', 'cash']);
  assert.equal(parse(mutated(value => { value.data[1].modulos = ['collections', 'portfolio', 'cash', 'cash']; })), false);
  for (const module of ['cash ', 'Cash', 'caja', 'future-module']) {
    assert.equal(parse(mutated(value => { value.data[1].modulos = [module]; })), false, module);
  }
  assert.equal(parse(mutated(value => { delete value.data[1].modulos; })), false, 'sin modulos');
});

test('precios: estructura, moneda, signo, céntimos y coherencia interna siguen siendo fail-closed', () => {
  assert.equal(parse(mutated(value => { value.data[0].moneda = 'DOP'; })), false);
  for (const invalid of [-12, 0, Number.POSITIVE_INFINITY, Number.NaN, '12', null]) {
    assert.equal(parse(mutated(value => { value.data[0].precios.mensual = invalid; })), false, String(invalid));
  }
  assert.deepEqual(issues(mutated(value => { value.data[0].precios.mensual = 12.345; })),
    ['ALGOBACK_PLAN_PRICE_PRECISION']);
  // anual = equivalente × 12, o equivalente = anual / 12 en céntimos, y
  // equivalente ≤ mensual: lo exige algoback_plan_catalog (107 y 137).
  assert.deepEqual(issues(mutated(value => { value.data[0].precios.anual = 100; })),
    ['ALGOBACK_PLAN_PRICES_INCOHERENT']);
  assert.deepEqual(issues(mutated(value => {
    value.data[0].precios = { mensual: 10, anual: 100, equivalente_mensual_anual: 8.34 };
  })), ['ALGOBACK_PLAN_PRICES_INCOHERENT']);
  assert.deepEqual(issues(mutated(value => {
    value.data[0].precios = { mensual: 10, anual: 144, equivalente_mensual_anual: 12 };
  })), ['ALGOBACK_PLAN_PRICES_INCOHERENT']);
});

test('la huella cambia con cualquier cambio comercial y no con los alias', () => {
  const base = normalizeCatalog(algoBackPlansContractFixture().data).fingerprint;
  for (const [label, mutation] of [
    ['precio', (value: any) => { value.data[0].precios = { mensual: 10, anual: 96, equivalente_mensual_anual: 8 }; }],
    ['límite', (value: any) => { value.data[1].limites.users = 9; }],
    ['módulos', (value: any) => { value.data[0].modulos = ['cash']; }],
    ['nombre', (value: any) => { value.data[2].nombre = 'Avanzado Plus'; }]
  ] as const) {
    const changed = normalizeCatalog(responseSchemas.GET_PLANS.parse(mutated(mutation)).data).fingerprint;
    assert.notEqual(changed, base, label);
  }
  assert.equal(normalizeCatalog(algoBackPlansCurrentResponseFixture().data as never).fingerprint, base);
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
  // Coherentes entre sí y con un precio nuevo de AlgoBack: válido.
  assert.equal(parse(actual(value => {
    value.data[0].precios.mensual = 20; value.data[0].precio_mensual = 20;
  })), true);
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
