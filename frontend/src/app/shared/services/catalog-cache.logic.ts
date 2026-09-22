/**
 * Caché de catálogos.
 *
 * Sucursales, productos de préstamo, roles y permisos se piden en casi cada
 * pantalla y cambian una vez al mes. Volver a traerlos en cada navegación es
 * la causa más visible de que la aplicación se sienta lenta.
 *
 * Lo que aquí **no** entra: nada financiero ni operativo vivo. Saldos,
 * cuotas, pagos, sesiones de caja y cualquier cifra que decida una operación
 * se piden siempre al servidor. Una lista de sucursales caducada muestra un
 * nombre viejo; un saldo caducado hace cobrar de menos. Por eso la lista de
 * catálogos permitidos es cerrada y hay una prueba que lo comprueba.
 */

/** Catálogos que pueden servirse desde la caché. */
export const CACHEABLE_CATALOGS = [
  'branches',
  'loan-products',
  'roles',
  'permissions',
  'payment-methods',
  'organization-settings'
] as const;

export type CacheableCatalog = (typeof CACHEABLE_CATALOGS)[number];

/**
 * Datos que nunca deben servirse desde la caché.
 *
 * Enumerados, y no solo ausentes, para que la prueba afirme algo concreto.
 */
export const NEVER_CACHEABLE = [
  'loans',
  'payments',
  'installments',
  'balances',
  'cash-sessions',
  'receipts',
  'work-inbox',
  'dashboard'
] as const;

/** Cinco minutos: un catálogo recién cambiado se ve en la siguiente pantalla. */
export const CATALOG_TTL_MS = 5 * 60 * 1000;

export function isCacheable(catalog: string): boolean {
  return (CACHEABLE_CATALOGS as readonly string[]).includes(catalog);
}

/**
 * Clave de la entrada.
 *
 * Lleva empresa y sucursal activa: dos empresas, o la misma empresa mirando
 * otra sucursal, no comparten resultados. Los parámetros de la consulta se
 * ordenan para que el mismo filtro escrito en otro orden acierte igual.
 */
export function catalogKey(input: {
  catalog: CacheableCatalog;
  tenantId: string;
  branchScope: string;
  params?: Record<string, string | number | boolean | null | undefined>;
}): string {
  const params = input.params ?? {};
  const encoded = Object.keys(params)
    .sort()
    .filter((name) => params[name] !== undefined && params[name] !== null)
    .map((name) => `${name}=${String(params[name])}`)
    .join('&');
  return `${input.catalog}|${input.tenantId}|${input.branchScope}|${encoded}`;
}

export interface CatalogEntry<T> {
  value: T;
  storedAt: number;
}

export function isFresh(
  entry: Pick<CatalogEntry<unknown>, 'storedAt'>,
  now: number,
  ttlMs = CATALOG_TTL_MS
): boolean {
  const age = now - entry.storedAt;
  // Un reloj que retrocede —cambio de hora, corrección de NTP— produciría
  // una edad negativa. Se trata como caducado: pedir de nuevo cuesta una
  // petición; servir algo indefinidamente cuesta un dato equivocado.
  return age >= 0 && age < ttlMs;
}

/** Claves que invalida un cambio en un catálogo. */
export function keysToInvalidate(
  keys: readonly string[],
  catalog: CacheableCatalog
): string[] {
  return keys.filter((key) => key.startsWith(`${catalog}|`));
}
