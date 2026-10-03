import { OPTIONAL_FEATURE_CATALOG, OPTIONAL_FEATURE_KEYS, optionalFeatureForApiPath, type OptionalFeatureKey } from '../shared/models/entitlements.contract';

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
export const MODULE_CODES = OPTIONAL_FEATURE_KEYS;
export type ModuleCode = OptionalFeatureKey;

export type ModuleWriteState =
  | 'LOADING'
  | 'ALLOWED'
  | 'READ_ONLY'
  | 'ENTITLEMENT_UNAVAILABLE';

export const MODULO_POR_RUTA: Readonly<Record<string, ModuleCode>> = Object.fromEntries(
  OPTIONAL_FEATURE_KEYS.flatMap(key => OPTIONAL_FEATURE_CATALOG[key].routes.map(route => [route, key]))
);
export const NOMBRE_MODULO: Readonly<Record<string, string>> = Object.fromEntries(
  OPTIONAL_FEATURE_KEYS.map(key => [key, OPTIONAL_FEATURE_CATALOG[key].label])
);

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

/** Same API boundaries as backend; core reports/workouts keep existing semantics. */
export function moduloDeApiPath(path: string): ModuleCode | null {
  const normalized = path.split('?')[0]!.split('#')[0]!;
  const api = normalized.lastIndexOf('/api/');
  return optionalFeatureForApiPath(api < 0 ? normalized : normalized.slice(api + 4));
}
