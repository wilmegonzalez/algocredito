/*
 * Los módulos que un plan puede incluir o no, y la ruta por la que se entra.
 *
 * El catálogo real vive en la base de datos y el backend manda claves
 * (`accounting`), no etiquetas: es él quien decide qué está bloqueado. Aquí
 * solo se traduce la clave al nombre que ya usa el menú, y se dice a qué ruta
 * corresponde para poder pintarle el candado.
 *
 * Qué plan hace falta NO está aquí: llega en `subscription.moduleUpgrades`,
 * porque cambiar qué incluye un plan es una decisión comercial y no debería
 * obligar a desplegar el frontend para que el mensaje deje de nombrar un plan
 * equivocado.
 */
export const MODULE_CODES = [
  'accounting', 'payroll', 'employees', 'collections', 'portfolio', 'cash'
] as const;

export type ModuleCode = typeof MODULE_CODES[number];

export type ModuleWriteState =
  | 'LOADING'
  | 'ALLOWED'
  | 'READ_ONLY'
  | 'ENTITLEMENT_UNAVAILABLE';

export const MODULO_POR_RUTA: Readonly<Record<string, ModuleCode>> = {
  '/contabilidad': 'accounting',
  '/nomina': 'payroll',
  '/empleados': 'employees',
  '/cobranza': 'collections',
  '/condonaciones': 'collections',
  '/metas-cobro': 'collections',
  '/gestion-cartera': 'portfolio',
  '/caja': 'cash'
};

export const NOMBRE_MODULO: Readonly<Record<string, string>> = {
  accounting: 'Contabilidad',
  payroll: 'Nómina',
  employees: 'Empleados',
  collections: 'Mora y cobranza',
  portfolio: 'Gestión de cartera',
  cash: 'Caja y conciliación'
};

/** El módulo al que pertenece una ruta, o `null` si está en el núcleo. */
export function moduloDeRuta(ruta: string): ModuleCode | null {
  const limpia = ruta.split('?')[0]!.split('#')[0]!;
  const directo = MODULO_POR_RUTA[limpia];
  if (directo) return directo;
  // `/cobranza/algo` pertenece a `/cobranza`. Se compara por segmento para que
  // `/cajaX` no entre por parecerse a `/caja`.
  const encontrada = Object.keys(MODULO_POR_RUTA)
    .find((base) => limpia.startsWith(`${base}/`));
  return encontrada ? MODULO_POR_RUTA[encontrada]! : null;
}

/** Fronteras HTTP de los módulos premium. Solo se usa para prevención UX. */
const MODULO_POR_API: readonly [string, ModuleCode][] = [
  ['/accounting', 'accounting'],
  ['/payroll', 'payroll'],
  ['/employees', 'employees'],
  ['/collections', 'collections'],
  ['/collection-goals', 'collections'],
  ['/workouts', 'collections'],
  ['/portfolio-aging', 'portfolio'],
  ['/portfolio-management', 'portfolio'],
  ['/cash', 'cash']
];

export function moduloDeApiPath(path: string): ModuleCode | null {
  const limpio = path.split('?')[0]!.replace(/\/+$/, '');
  const match = MODULO_POR_API.find(([base]) =>
    limpio === base || limpio.endsWith(base)
    || limpio.startsWith(`${base}/`) || limpio.includes(`${base}/`)
  );
  return match?.[1] ?? null;
}
