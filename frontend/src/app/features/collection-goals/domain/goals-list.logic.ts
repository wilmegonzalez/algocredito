/*
 * Cómo se listan las metas de cobro.
 *
 * Las mismas tres vistas del resto de la aplicación. La ficha es la de
 * partida aquí, a diferencia de los listados de préstamos o clientes: una
 * meta se lee por su avance —barra, días restantes, ritmo diario— y eso no
 * cabe en una fila. La tabla y la lista existen para comparar muchas metas
 * entre sí, que es lo que no se podía hacer cuando solo había fichas.
 */

export type GoalListView = 'CARDS' | 'TABLE' | 'COMPACT';

export const GOAL_LIST_VIEWS: readonly {
  value: GoalListView; label: string; hint: string;
}[] = [
  { value: 'CARDS', label: 'Fichas', hint: 'Ver cada meta con su avance completo' },
  { value: 'TABLE', label: 'Tabla', hint: 'Comparar metas en tabla' },
  { value: 'COMPACT', label: 'Lista', hint: 'Ver las metas en lista compacta' }
];

export const GOAL_LIST_VIEW_STORAGE_KEY = 'algocredito.goals.view';

/**
 * Interpreta la vista guardada.
 *
 * Lo que hay en el navegador lo puede editar cualquiera: un valor que no sea
 * de la lista vuelve a fichas en vez de dejar la pantalla sin dibujar nada.
 */
export function readGoalListView(raw: string | null | undefined): GoalListView {
  return GOAL_LIST_VIEWS.some((view) => view.value === raw)
    ? raw as GoalListView
    : 'CARDS';
}

/** El avance en porcentaje entero, para el rótulo y la barra. */
export function goalProgressPercent(percentage: number | undefined): number {
  if (!Number.isFinite(percentage ?? NaN)) return 0;
  return Math.max(0, Math.round(percentage as number));
}

/**
 * Cómo va una meta respecto de lo esperado, en una palabra.
 *
 * El porcentaje solo no dice si va bien: el 40 % a mitad de mes es normal y
 * el 40 % el día 28 es un problema. Se compara el avance con el tiempo
 * transcurrido, que es lo que ya calcula el servidor.
 */
export function goalPace(
  percentage: number | undefined,
  elapsedDays: number | undefined,
  totalDays: number | undefined
): 'AHEAD' | 'ON_TRACK' | 'BEHIND' | 'UNKNOWN' {
  const avance = goalProgressPercent(percentage);
  if (!totalDays || !Number.isFinite(elapsedDays ?? NaN)) return 'UNKNOWN';
  const esperado = ((elapsedDays as number) / totalDays) * 100;
  if (avance >= esperado + 5) return 'AHEAD';
  if (avance >= esperado - 5) return 'ON_TRACK';
  return 'BEHIND';
}

export const GOAL_PACE_LABELS: Record<
  ReturnType<typeof goalPace>, string
> = {
  AHEAD: 'Adelantada',
  ON_TRACK: 'En ritmo',
  BEHIND: 'Atrasada',
  UNKNOWN: 'Sin ritmo'
};
