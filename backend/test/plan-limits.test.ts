import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  TRIAL_DEFAULT_LIMITS,
  TRIAL_DURATION_DAYS,
  evaluateResourceLimit,
  evaluateSeatAccess,
  isReadOnlyRequest,
  moduleLabel,
  optionalModuleFor,
  OPTIONAL_MODULE_KEYS,
  resourceLimitError
} from '../src/modules/subscriptions/plan-limits.service.js';

test('la prueba dura siete días', () => {
  assert.equal(TRIAL_DURATION_DAYS, 7);
});

test('los valores por defecto son los pedidos para la prueba', () => {
  assert.deepEqual(TRIAL_DEFAULT_LIMITS, {
    loans: 5,
    clients: 5,
    branches: 1,
    users: 1
  });
});

test('el cupo se agota al alcanzar el límite, no al superarlo', () => {
  const casi = evaluateResourceLimit({
    subscriptionStatus: 'TRIALING', current: 4, trialLimit: 5, planLimit: 100
  });
  assert.equal(casi.allowed, true);
  const lleno = evaluateResourceLimit({
    subscriptionStatus: 'TRIALING', current: 5, trialLimit: 5, planLimit: 100
  });
  assert.equal(lleno.allowed, false);
  assert.equal(lleno.used, 5);
  assert.equal(lleno.limit, 5);
  assert.equal(lleno.scope, 'TRIAL');
});

test('una empresa que ya superó el límite conserva lo creado y no puede crear más', () => {
  const decision = evaluateResourceLimit({
    subscriptionStatus: 'TRIALING', current: 57, trialLimit: 5, planLimit: null
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.used, 57);
});

/*
 * El cambio de la 097: fuera de la prueba ya no es «sin límite», es el cupo
 * del plan. Antes clientes y productos de préstamo no tenían techo en ningún
 * plan de pago y la diferencia entre Profesional y Empresarial era el precio.
 */
test('fuera de la prueba manda el cupo del plan, no el de la prueba', () => {
  for (const status of ['ACTIVE', 'GRACE_PERIOD', 'PAST_DUE', 'SUSPENDED']) {
    const dentro = evaluateResourceLimit({
      subscriptionStatus: status, current: 99, trialLimit: 5, planLimit: 100
    });
    assert.equal(dentro.allowed, true, `${status} debía admitir el número 100`);
    assert.equal(dentro.scope, 'PLAN');

    const fuera = evaluateResourceLimit({
      subscriptionStatus: status, current: 100, trialLimit: 5, planLimit: 100
    });
    assert.equal(fuera.allowed, false, `${status} debía agotarse en 100`);
  }
});

test('el plan Empresarial no tiene techo: null es sin límite', () => {
  const decision = evaluateResourceLimit({
    subscriptionStatus: 'ACTIVE', current: 50_000, trialLimit: 5, planLimit: null
  });
  assert.equal(decision.allowed, true);
  assert.equal(decision.limit, null);
});

test('durante la prueba manda la prueba aunque el plan permita más', () => {
  const decision = evaluateResourceLimit({
    subscriptionStatus: 'TRIALING', current: 5, trialLimit: 5, planLimit: 500
  });
  assert.equal(decision.allowed, false);
  assert.equal(decision.limit, 5);
});

test('los módulos opcionales se reconocen por su ruta', () => {
  const casos: Array<[string, string]> = [
    ['/accounting', 'accounting'],
    ['/accounting/journal-entries', 'accounting'],
    ['/payroll/periods', 'payroll'],
    ['/employees', 'employees'],
    ['/employees/abc/documents', 'employees'],
    ['/collections/delinquency', 'collections'],
    ['/collection-goals', 'collections'],
    ['/loans/2f9c1d84-0000-4000-8000-000000000001/collections', 'collections'],
    [
      '/loans/2f9c1d84-0000-4000-8000-000000000001/collections/late-fee-waivers',
      'collections'
    ],
    ['/portfolio-management', 'portfolio'],
    ['/portfolio-transfers/pending', 'portfolio'],
    ['/portfolio-officer-history', 'portfolio'],
    ['/cash', 'cash'],
    ['/cash/sessions/abc', 'cash'],
    ['/reconciliation', 'cash']
  ];
  for (const [ruta, clave] of casos) {
    assert.equal(
      optionalModuleFor(ruta)?.key, clave,
      `${ruta} debía pertenecer a ${clave}`
    );
  }
});

test('las rutas del producto incluido no se bloquean', () => {
  const incluidas = [
    '/clients', '/loans', '/payments', '/receipts', '/dashboard/summary',
    '/branches', '/users', '/reports', '/loan-products',
    // El análisis de cartera es un reporte y los reportes están en el núcleo.
    // Solo la GESTIÓN de cartera pertenece a un módulo de pago.
    '/portfolio-aging', '/portfolio-aging/summary',
    // Parecidas a las bloqueadas, pero de otro módulo.
    '/accounting-nothing', '/loans/abc/collections-report', '/employeesx',
    '/cashflow', '/portfolio-agingx'
  ];
  for (const ruta of incluidas) {
    assert.equal(
      optionalModuleFor(ruta), null,
      `${ruta} no debía bloquearse`
    );
  }
});

/*
 * Un módulo fuera del plan se mira pero no se toca.
 *
 * Antes se cerraba también la lectura, y la empresa tenía que decidir si
 * pagar sin haber visto nunca qué compraba.
 */
test('la lectura pasa y la escritura no', () => {
  for (const metodo of ['GET', 'HEAD', 'OPTIONS', 'get', 'head']) {
    assert.equal(isReadOnlyRequest(metodo), true, `${metodo} debía ser lectura`);
  }
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'delete']) {
    assert.equal(isReadOnlyRequest(metodo), false, `${metodo} debía ser escritura`);
  }
});

test('el error de límite es 403 con código y cifras, no un 500 genérico', () => {
  const error = resourceLimitError(
    'CLIENTS',
    { allowed: false, used: 5, limit: 5, scope: 'TRIAL' },
    { code: 'ESSENTIAL', name: 'Esencial' }
  ) as Error & {
    status: number; code: string; details: Record<string, unknown>;
  };
  assert.equal(error.status, 403);
  assert.equal(error.code, 'TRIAL_CLIENT_LIMIT');
  assert.match(error.message, /5 clientes/);
  assert.match(error.message, /Sube al plan Esencial/);
  assert.deepEqual(error.details, {
    used: 5, limit: 5, remaining: 0, scope: 'TRIAL',
    upgradeTo: { code: 'ESSENTIAL', name: 'Esencial' }
  });
});

test('el cupo del plan usa su propio código, distinto del de la prueba', () => {
  const error = resourceLimitError(
    'LOAN_PRODUCTS',
    { allowed: false, used: 3, limit: 3, scope: 'PLAN' },
    { code: 'PROFESSIONAL', name: 'Profesional' }
  ) as Error & { code: string };
  assert.equal(error.code, 'PLAN_LOAN_PRODUCT_LIMIT');
  assert.match(error.message, /Tu plan actual permite 3 productos de préstamo/);
  assert.match(error.message, /Sube al plan Profesional/);
});

test('sin plan superior el mensaje no inventa uno', () => {
  const error = resourceLimitError(
    'USERS',
    { allowed: false, used: 3, limit: 3, scope: 'PLAN' },
    null
  );
  assert.match(error.message, /Contrata un plan superior/);
  assert.doesNotMatch(error.message, /Sube al plan/);
});

test('el mensaje de una sola sucursal va en singular', () => {
  const error = resourceLimitError(
    'BRANCHES',
    { allowed: false, used: 1, limit: 1, scope: 'TRIAL' },
    null
  );
  assert.match(error.message, /permite 1 sucursal\./);
});

test('el catálogo de módulos tiene los seis y todos con etiqueta', () => {
  assert.deepEqual([...OPTIONAL_MODULE_KEYS], [
    'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
  ]);
  for (const clave of OPTIONAL_MODULE_KEYS) {
    assert.notEqual(moduleLabel(clave), clave, `${clave} no tiene etiqueta legible`);
  }
});

test('un plan sin módulos declarados deja fuera los seis', () => {
  const incluidos: string[] = [];
  assert.deepEqual(
    OPTIONAL_MODULE_KEYS.filter((clave) => !incluidos.includes(clave)),
    ['accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash']
  );
});

test('el plan Profesional no deja ninguno bloqueado', () => {
  const incluidos = [
    'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
  ];
  assert.deepEqual(
    OPTIONAL_MODULE_KEYS.filter((c) => !incluidos.includes(c)),
    []
  );
});

/*
 * El middleware de módulos: deja mirar, no deja tocar.
 *
 * La regla vive en el método HTTP y no en una lista de rutas para que una ruta
 * nueva de un módulo de pago quede cubierta sola. Estas comprobaciones son
 * sobre el archivo porque el middleware abre una conexión de base de datos; lo
 * que sí se puede fijar sin ella es la forma de la decisión.
 */
test('el middleware deja pasar la lectura y solo corta la escritura', () => {
  const fuente = readFileSync(
    new URL(
      '../src/modules/subscriptions/plan-modules.middleware.ts',
      import.meta.url
    ),
    'utf8'
  );
  // La lectura sigue su camino aunque el módulo no esté incluido.
  assert.match(fuente, /if \(isReadOnlyRequest\(req\.method\)\)/);
  // Y solo después de eso se responde 402.
  assert.ok(
    fuente.indexOf('isReadOnlyRequest(req.method)')
      < fuente.indexOf("res.status(402)"),
    'el 402 se responde antes de mirar si la peticion es de lectura'
  );
  // El 402 nombra el plan que hace falta: sin eso, la persona sabe que no
  // puede pero no qué contratar.
  assert.match(fuente, /requiredPlan: plan/);
  assert.match(fuente, /cheapestPlanWithModule/);
  assert.match(fuente, /recommendedExternalPlan/);
  assert.match(fuente, /getEffectiveEntitlements/);
  assert.match(fuente, /assertFeature/);
});

test('el plan que hace falta sale de la base de datos, no del código', () => {
  const repositorio = readFileSync(
    new URL(
      '../src/modules/subscriptions/plan-limits.repository.ts',
      import.meta.url
    ),
    'utf8'
  );
  /*
   * Se ordena por precio para que sea el mas barato que sirve, no uno
   * cualquiera: ofrecer Empresarial cuando Profesional ya bastaba es
   * venderle de mas a quien pregunta.
   */
  assert.match(repositorio, /ORDER BY price_monthly, created_at\s*\n\s*LIMIT 1/);
  // Y contra lo que la empresa YA tiene, no contra su cupo actual: con 100
  // clientes, ofrecer un plan de 100 es ofrecer el mismo muro.
  assert.match(repositorio, /\$\{planColumn\} IS NULL OR \$\{planColumn\} > \$1/);
});

/*
 * El cupo de asientos, que antes solo existía durante la prueba.
 *
 * Fuera de ella el cupo se aplicaba únicamente al invitar, así que una empresa
 * con diez miembros que pasara a un plan de dos seguía con diez personas
 * entrando: el número quedaba escrito en la tarjeta de precios y en ningún
 * otro sitio.
 */
test('el propietario entra siempre, aunque el cupo sea uno', () => {
  assert.equal(
    evaluateSeatAccess({
      isOwner: true, seatPosition: 1, limit: 1, hasActiveOwner: true
    }).allowed,
    true
  );
  // Y también si por lo que sea quedó fuera del cupo: es quien puede ampliarlo.
  assert.equal(
    evaluateSeatAccess({
      isOwner: true, seatPosition: 7, limit: 2, hasActiveOwner: true
    }).allowed,
    true
  );
});

test('entran los primeros del cupo y el resto no', () => {
  const conCupo = (puesto: number) => evaluateSeatAccess({
    isOwner: false, seatPosition: puesto, limit: 3, hasActiveOwner: true
  }).allowed;
  assert.equal(conCupo(2), true);
  assert.equal(conCupo(3), true, 'el tercero de tres sí entra');
  assert.equal(conCupo(4), false);
  assert.equal(conCupo(11), false);
});

test('un plan sin cupo declarado no cierra la puerta a nadie', () => {
  assert.equal(
    evaluateSeatAccess({
      isOwner: false, seatPosition: 400, limit: null, hasActiveOwner: true
    }).allowed,
    true
  );
});

/*
 * Sin propietario activo la empresa no tendría cómo ampliar el plan ni cómo
 * desactivar a nadie: quedaría cerrada desde fuera y sin llave por dentro.
 */
test('sin propietario activo no se bloquea a nadie', () => {
  assert.equal(
    evaluateSeatAccess({
      isOwner: false, seatPosition: 9, limit: 1, hasActiveOwner: false
    }).allowed,
    true
  );
});

test('sin puesto no se decide aquí: la membresía inactiva es otra cosa', () => {
  assert.equal(
    evaluateSeatAccess({
      isOwner: false, seatPosition: null, limit: 1, hasActiveOwner: true
    }).allowed,
    true
  );
});

test('el error de asiento dice el puesto y el cupo, no un número inventado', () => {
  const asiento = evaluateSeatAccess({
    isOwner: false, seatPosition: 5, limit: 2, hasActiveOwner: true
  });
  assert.deepEqual(asiento, { allowed: false, seatPosition: 5, limit: 2 });
  const error = resourceLimitError(
    'USERS',
    {
      allowed: false, used: asiento.seatPosition,
      limit: asiento.limit, scope: 'PLAN'
    },
    { code: 'ENTERPRISE', name: 'Empresarial' }
  ) as Error & { status: number; code: string };
  assert.equal(error.status, 403);
  assert.equal(error.code, 'PLAN_USER_LIMIT');
  assert.match(error.message, /2 personas con acceso/);
  assert.match(error.message, /Sube al plan Empresarial/);
});

/*
 * El cupo del plan tiene que aplicarse en TODOS los caminos que abren sesión,
 * no solo en el login: acceso normal, MFA, selección y cambio de empresa, y
 * renovación pasan todos por el mismo sitio.
 */
test('el cupo se comprueba fuera de la prueba, no solo durante ella', () => {
  const fuente = readFileSync(
    new URL('../src/modules/auth/auth-flow.service.ts', import.meta.url),
    'utf8'
  );
  assert.doesNotMatch(
    fuente,
    /if \(subscription\?\.status === 'TRIALING' && account\.isTenantOwner !== true\)/,
    'el cupo volvió a mirar solo la prueba'
  );
  assert.match(fuente, /if \(subscription && account\.isTenantOwner !== true\)/);
  // El cupo sale del acceso efectivo ya resuelto. Así conserva prueba/plan
  // local y, bajo AlgoBack, usa el snapshot confirmado en vez del plan legado.
  assert.match(
    fuente,
    /limit: subscription\.entitlements\.limits\.users/
  );
  // Y el puesto se ordena, no se cuenta: por antigüedad y con el propietario
  // delante, para que entren las mismas personas todos los días.
  assert.match(
    fuente,
    /ORDER BY membership_is_owner_237\(m\.tenant_id,m\.id\) DESC, m\.created_at, m\.id/
  );
});
