/**
 * Quién cerró o reabrió y con qué motivo es información de toda la empresa (C-12).
 * Esto solo decide qué se entrega a quien no tiene acceso a todas las sucursales:
 * lo guardado, los cierres y los asientos no cambian.
 */

type Row = Record<string, unknown>;

/** Lo que hace falta para asentar. Lista cerrada: un campo nuevo no sale solo. */
export function periodForScope(period: Row, canViewAll: boolean): Row {
  if (canViewAll) return period;
  const { id, periodStart, periodEnd, fiscalYear, status } = period;
  return { id, periodStart, periodEnd, fiscalYear, status };
}

const CLOSING_SOURCE = 'accounting_year_close';
const ACTOR_FIELDS = ['createdBy', 'createdByUserId', 'createdByName', 'postedBy', 'postedByUserId', 'postedByName'];

/**
 * Los asientos del cierre anual siguen visibles porque mueven saldos, pero sin su
 * autor ni el motivo que el reverso guarda tras los dos puntos de su descripción:
 * «Reverso de Cierre del ejercicio 2025: motivo». Las demás filas no cambian.
 */
export function closingEntryForScope<T extends object>(row: T, canViewAll: boolean): T {
  const source = row as Row;
  if (canViewAll || source.sourceType !== CLOSING_SOURCE) return row;
  const safe: Row = { ...source };
  for (const field of ACTOR_FIELDS) if (field in safe) safe[field] = null;
  if (typeof safe.description === 'string') safe.description = safe.description.split(':')[0];
  return safe as T;
}
