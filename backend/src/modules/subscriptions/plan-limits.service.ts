/*
 * Qué cabe en cada plan y qué módulos incluye.
 *
 * Hay dos techos distintos y conviene no confundirlos:
 *
 * - El del **período de prueba**, que vive en `subscriptions` para que la
 *   plataforma interna pueda ampliar una prueba concreta sin tocar el
 *   catálogo comercial.
 * - El del **plan contratado**, que vive en `plans` y es el mismo para todas
 *   las empresas que pagan lo mismo.
 *
 * Antes solo existía el primero: fuera de la prueba, clientes y productos de
 * préstamo no tenían techo en ningún plan. Ahora manda el que corresponda al
 * estado de la suscripción, y `null` significa sin límite, que es como se
 * expresa el plan Empresarial.
 */

/** Duración de una prueba nueva. Las que ya están en curso no se recortan. */
export const TRIAL_DURATION_DAYS = 7;

/** Valores por defecto de una prueba, iguales a los de la migración 097. */
export const TRIAL_DEFAULT_LIMITS = {
  loans: 5,
  clients: 5,
  branches: 1,
  users: 1
} as const;

/**
 * Recursos con cupo.
 *
 * `ACTIVE_LOANS` no está aquí porque los préstamos se cuentan dentro de la
 * misma transacción que los crea, junto con el resto de comprobaciones de
 * originación: ver `loan-limit.service.ts`.
 */
export type LimitedResource = 'CLIENTS' | 'BRANCHES' | 'USERS' | 'LOAN_PRODUCTS';

export interface LimitDecision {
  allowed: boolean;
  used: number;
  /** `null` es sin límite. */
  limit: number | null;
  /** Qué techo decidió: el de la prueba o el del plan contratado. */
  scope: 'TRIAL' | 'PLAN';
}

/**
 * El cupo que aplica sale del estado, no de cuál sea más estricto.
 *
 * Durante la prueba manda el de la prueba aunque el plan permita más: esa es
 * justamente la diferencia entre probar y contratar. Fuera de ella manda el
 * del plan aunque la prueba fuera más generosa, que no puede pasar porque la
 * verificación 094 lo impide.
 */
export function evaluateResourceLimit(input: {
  subscriptionStatus: string;
  current: number;
  trialLimit: number | null;
  planLimit: number | null;
}): LimitDecision {
  const enPrueba = input.subscriptionStatus === 'TRIALING';
  const limite = enPrueba ? input.trialLimit : input.planLimit;
  return {
    allowed: limite === null || input.current < limite,
    used: input.current,
    limit: limite,
    scope: enPrueba ? 'TRIAL' : 'PLAN'
  };
}

/**
 * Si una persona puede abrir sesión con el cupo de asientos del plan.
 *
 * El cupo es de USO, no de existencia: las cuentas que sobran no se borran ni
 * se desactivan, solo no entran, y vuelven en cuanto se amplía el plan. Así
 * una empresa que ya tenía diez personas no pierde nada al aplicársele esta
 * política ni al bajar de plan.
 *
 * `seatPosition` es el puesto de la persona entre las membresías activas,
 * ordenadas por antigüedad y con el propietario delante. Se usa el puesto y no
 * un contador porque un cupo por orden de llegada cambiaría de dueño cada
 * mañana: con el puesto entran las mismas personas todos los días, y la
 * empresa decide a quién desactiva si quiere cambiarlas.
 */
export function evaluateSeatAccess(input: {
  isOwner: boolean;
  seatPosition: number | null;
  limit: number | null;
  hasActiveOwner: boolean;
}): { allowed: boolean; seatPosition: number; limit: number } {
  const puesto = input.seatPosition ?? 0;
  const limite = input.limit ?? 0;
  // El propietario entra siempre. Es quien contrata y quien puede ampliar.
  if (input.isOwner) return { allowed: true, seatPosition: puesto, limit: limite };
  // Sin cupo declarado no hay techo: es como se expresa el plan Empresarial.
  if (input.limit === null) return { allowed: true, seatPosition: puesto, limit: 0 };
  // Sin puesto, la membresía no está activa: eso lo decide otra comprobación,
  // no esta. Negar aquí convertiría un problema en dos.
  if (input.seatPosition === null) {
    return { allowed: true, seatPosition: 0, limit: limite };
  }
  /*
   * Sin propietario activo no se cierra la puerta a nadie: dejar una empresa
   * sin ningún acceso es peor que permitir uno de más, y desde dentro no hay
   * forma de recuperarla.
   */
  if (!input.hasActiveOwner) {
    return { allowed: true, seatPosition: puesto, limit: limite };
  }
  return {
    allowed: puesto <= input.limit,
    seatPosition: puesto,
    limit: input.limit
  };
}

export type ModuleKey =
  | 'accounting' | 'payroll' | 'employees'
  | 'collections' | 'portfolio' | 'cash';

export interface OptionalModule {
  key: ModuleKey;
  label: string;
  matches: RegExp;
}

/*
 * Los módulos se bloquean por ruta, no por permiso.
 *
 * El permiso dice qué puede hacer una persona; esto dice qué incluye el
 * producto contratado. Mezclarlos haría que ampliar el plan pareciera un
 * cambio de rol, y que bajar de plan dejara permisos huérfanos.
 *
 * `/loans/:id/collections...` entra en el bloqueo porque la gestión de mora
 * cuelga del préstamo aunque pertenezca al módulo de cobranza.
 *
 * `/portfolio-aging` NO entra: el análisis de cartera es un reporte y los
 * reportes están en el núcleo. Lo que el plan cierra es la gestión, que es
 * la que mueve carteras y reasigna oficiales.
 */
export const OPTIONAL_MODULES: readonly OptionalModule[] = [
  {
    key: 'accounting',
    label: 'Contabilidad',
    matches: /^\/accounting(\/|$)/
  },
  {
    key: 'payroll',
    label: 'Nómina',
    matches: /^\/payroll(\/|$)/
  },
  {
    key: 'employees',
    label: 'Empleados',
    matches: /^\/employees(\/|$)/
  },
  {
    key: 'collections',
    label: 'Mora y cobranza',
    matches: /^\/(collections|collection-goals)(\/|$)|^\/loans\/[^/]+\/collections(\/|$)/
  },
  {
    key: 'portfolio',
    label: 'Gestión de cartera',
    matches: /^\/(portfolio-management|portfolio-transfers|portfolio-officer-history|portfolio-rates)(\/|$)/
  },
  {
    key: 'cash',
    label: 'Caja y conciliación',
    matches: /^\/(cash|reconciliation)(\/|$)/
  }
];

/** El módulo opcional al que pertenece una ruta, o `null` si está en el núcleo. */
export function optionalModuleFor(path: string): OptionalModule | null {
  return OPTIONAL_MODULES.find((modulo) => modulo.matches.test(path)) ?? null;
}

/** Claves de los módulos que un plan puede incluir o no. */
export const OPTIONAL_MODULE_KEYS: readonly ModuleKey[] =
  OPTIONAL_MODULES.map((modulo) => modulo.key);

/** Etiqueta legible de un módulo, para los mensajes de bloqueo. */
export function moduleLabel(key: string): string {
  return OPTIONAL_MODULES.find((modulo) => modulo.key === key)?.label ?? key;
}

/*
 * Los métodos que solo leen.
 *
 * Un módulo fuera del plan se puede mirar pero no usar: la empresa entra,
 * ve la pantalla con sus datos y entiende qué está contratando antes de
 * pagarlo. Cerrarlo entero obligaba a decidir a ciegas.
 *
 * La lista es de métodos, no de rutas: cualquier ruta nueva del módulo queda
 * cubierta sin tener que acordarse de añadirla.
 */
const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isReadOnlyRequest(method: string): boolean {
  return READ_ONLY_METHODS.has(method.toUpperCase());
}

const RESOURCE_LABELS: Record<LimitedResource, {
  singular: string;
  plural: string;
}> = {
  CLIENTS: { singular: 'cliente', plural: 'clientes' },
  BRANCHES: { singular: 'sucursal', plural: 'sucursales' },
  USERS: { singular: 'persona con acceso', plural: 'personas con acceso' },
  LOAN_PRODUCTS: {
    singular: 'producto de préstamo',
    plural: 'productos de préstamo'
  }
};

const RESOURCE_CODES: Record<LimitedResource, { trial: string; plan: string }> = {
  CLIENTS: { trial: 'TRIAL_CLIENT_LIMIT', plan: 'PLAN_CLIENT_LIMIT' },
  BRANCHES: { trial: 'TRIAL_BRANCH_LIMIT', plan: 'PLAN_BRANCH_LIMIT' },
  USERS: { trial: 'TRIAL_USER_LIMIT', plan: 'PLAN_USER_LIMIT' },
  LOAN_PRODUCTS: {
    trial: 'TRIAL_LOAN_PRODUCT_LIMIT',
    plan: 'PLAN_LOAN_PRODUCT_LIMIT'
  }
};

/**
 * Error controlado que el manejador central convierte en 403 con `code`.
 *
 * No es 402: la suscripción sigue siendo válida y el resto del producto
 * funciona. Lo que no cabe es un elemento más.
 *
 * `upgradeTo` es el plan más barato donde sí cabría. Sin él el mensaje diría
 * «contrata un plan» sin decir cuál, que es donde se abandona la compra.
 */
export function resourceLimitError(
  resource: LimitedResource,
  decision: LimitDecision,
  upgradeTo: { code: string; name: string } | null
): Error {
  const etiqueta = RESOURCE_LABELS[resource];
  const limite = decision.limit ?? 0;
  const cuantos = `${limite} ${limite === 1 ? etiqueta.singular : etiqueta.plural}`;
  const origen = decision.scope === 'TRIAL'
    ? `El período de prueba permite ${cuantos}.`
    : `Tu plan actual permite ${cuantos}.`;
  const salida = upgradeTo
    ? ` Sube al plan ${upgradeTo.name} para registrar más.`
    : ' Contrata un plan superior para registrar más.';
  const mensaje = origen + salida;
  return Object.assign(new Error(mensaje), {
    status: 403,
    code: RESOURCE_CODES[resource][decision.scope === 'TRIAL' ? 'trial' : 'plan'],
    message: mensaje,
    details: {
      used: decision.used,
      limit: decision.limit,
      remaining: 0,
      scope: decision.scope,
      upgradeTo
    }
  });
}
