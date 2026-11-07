/**
 * Accesos recientes y favoritos.
 *
 * Quien trabaja una cartera vuelve todo el día a los mismos veinte
 * clientes. Obligarle a buscarlos cada vez es fricción pura.
 *
 * Viven solo en memoria de la pestaña durante la sesión, igual que los borradores: son una preferencia de
 * quien usa la aplicación, no un dato de la empresa. Guardarlos en la base
 * añadiría escrituras en cada navegación sin aportar nada que la auditoría
 * no registre ya.
 *
 * La clave incluye empresa y usuario, así que **nunca se cruzan entre
 * empresas**: en un ordenador compartido, o con alguien que atiende dos
 * empresas, la lista de uno no aparece en la del otro.
 */

export const RECENT_PREFIX = 'algocredito.recent';
export const FAVORITE_PREFIX = 'algocredito.favorite';

/** Más allá de esto deja de ser «reciente» y estorba. */
export const RECENT_LIMIT = 12;
/** Los favoritos los elige la persona; el tope evita una lista inmanejable. */
export const FAVORITE_LIMIT = 30;

/**
 * Qué se puede marcar como favorito o quedar como reciente.
 *
 * `REPORT` va aparte de `SCREEN` a propósito: un reporte no es una pantalla
 * cualquiera, se abre con filtros y se repite mucho más. Separarlos permite
 * que el catálogo enseñe solo sus favoritos sin mezclarlos con los accesos
 * generales, y que el panel de acceso rápido siga mostrando ambos.
 */
export type VisitableKind = 'CLIENT' | 'LOAN' | 'SCREEN' | 'REPORT';

export interface VisitedItem {
  kind: VisitableKind;
  /** Identificador del expediente, o la ruta cuando es una pantalla. */
  id: string;
  label: string;
  /** Dato secundario: número de préstamo, documento, sucursal. */
  caption?: string;
  route: string;
  visitedAt: number;
}

export function storageKey(
  prefix: string,
  input: { tenantId: string; userId: string }
): string {
  return `${prefix}.${input.tenantId}.${input.userId}`;
}

/**
 * Añade una visita al principio y retira la repetida.
 *
 * Volver a un cliente no debe crear una segunda entrada: lo sube al primer
 * puesto, que es lo que la persona espera.
 */
export function addVisit(
  current: readonly VisitedItem[],
  visit: VisitedItem,
  limit = RECENT_LIMIT
): VisitedItem[] {
  const withoutDuplicate = current.filter(
    (item) => !(item.kind === visit.kind && item.id === visit.id)
  );
  return [visit, ...withoutDuplicate].slice(0, limit);
}

/** Alterna un favorito. Devuelve la lista nueva. */
export function toggleFavorite(
  current: readonly VisitedItem[],
  item: VisitedItem,
  limit = FAVORITE_LIMIT
): VisitedItem[] {
  const existing = current.find(
    (entry) => entry.kind === item.kind && entry.id === item.id
  );
  if (existing) {
    return current.filter(
      (entry) => !(entry.kind === item.kind && entry.id === item.id)
    );
  }
  return [item, ...current].slice(0, limit);
}

export function isFavorite(
  current: readonly VisitedItem[],
  input: { kind: VisitableKind; id: string }
): boolean {
  return current.some(
    (entry) => entry.kind === input.kind && entry.id === input.id
  );
}

/**
 * Descarta lo que ya no se puede usar.
 *
 * Una entrada sin ruta o sin nombre solo produce un enlace roto; mejor no
 * ofrecerla.
 */
export function usableItems(
  items: readonly unknown[]
): VisitedItem[] {
  return items.filter((item): item is VisitedItem => {
    if (!item || typeof item !== 'object') return false;
    const candidate = item as Partial<VisitedItem>;
    return Boolean(
      candidate.kind && candidate.id && candidate.label && candidate.route
    ) && Number.isFinite(candidate.visitedAt);
  });
}

export function parseItems(raw: string | null): VisitedItem[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? usableItems(parsed) : [];
  } catch {
    // Una lista ilegible se trata como vacía: nunca debe romper la
    // navegación.
    return [];
  }
}
