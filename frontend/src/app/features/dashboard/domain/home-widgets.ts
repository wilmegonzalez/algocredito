import type { HomeFunctionCode } from '../models/dashboard.models';

/**
 * Bloques del Inicio y su personalización.
 *
 * Cada función operativa tiene sus bloques. Los **fijos** —pendientes,
 * acciones rápidas y el estado propio de la función— no se pueden ocultar
 * ni mover: son la razón de entrar. Los secundarios sí se pueden ocultar y
 * ordenar, y esa elección se guarda por función en el navegador.
 *
 * La lista de bloques la decide el código, no lo guardado: si una versión
 * añade un bloque, aparece; si retira uno, la preferencia huérfana se
 * descarta. Nada aquí toca permisos: un bloque presente se pinta solo si
 * el servidor mandó datos para él.
 */

export interface HomeWidgetDefinition {
  id: string;
  label: string;
  /** No se puede ocultar ni mover. */
  locked?: boolean;
}

export interface HomeWidgetLayout extends HomeWidgetDefinition {
  hidden: boolean;
}

export interface StoredHomeLayout {
  order: string[];
  hidden: string[];
}

export const HOME_WIDGETS: Readonly<Record<HomeFunctionCode, readonly HomeWidgetDefinition[]>> = {
  /*
   * El cajero no personaliza: su inicio es un puesto de trabajo fijo
   * (`CashierWorkspaceComponent`) con contexto, gaveta, acción, pendientes
   * y actividad en el orden en que se trabaja.
   */
  CASHIER: [
    { id: 'pending', label: 'Pendientes', locked: true },
    { id: 'cash-status', label: 'Mi caja', locked: true },
    { id: 'actions', label: 'Acciones rápidas', locked: true },
    { id: 'activity', label: 'Actividad reciente', locked: true }
  ],
  CASH_OFFICER: [
    { id: 'pending', label: 'Pendientes de aprobación', locked: true },
    { id: 'registers', label: 'Estado de cajas', locked: true },
    { id: 'actions', label: 'Acciones rápidas', locked: true },
    { id: 'custody', label: 'Mi custodia' },
    { id: 'counters', label: 'Movimiento del día' }
  ],
  BUSINESS_OFFICER: [
    { id: 'pending', label: 'Pendientes', locked: true },
    { id: 'portfolio', label: 'Mi cartera', locked: true },
    { id: 'actions', label: 'Acciones rápidas', locked: true },
    { id: 'promises', label: 'Promesas de hoy' },
    { id: 'tasks', label: 'Tareas del día' }
  ],
  GENERAL: [
    { id: 'pending', label: 'Trabajo pendiente', locked: true },
    { id: 'actions', label: 'Acciones rápidas', locked: true },
    { id: 'metrics', label: 'Indicadores' },
    { id: 'due', label: 'Cobros próximos' },
    { id: 'recent-loans', label: 'Préstamos recientes' },
    { id: 'trend', label: 'Tendencia de cobros' }
  ]
};

export function homeLayoutStorageKey(functionCode: HomeFunctionCode): string {
  return `algocredito.home.layout.${functionCode}`;
}

/** Lo guardado, validado; cualquier cosa rara vale como «sin preferencia». */
export function parseStoredLayout(raw: string | null): StoredHomeLayout | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredHomeLayout>;
    const strings = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
    return { order: strings(value.order), hidden: strings(value.hidden) };
  } catch {
    return null;
  }
}

/**
 * Disposición efectiva: los fijos primero en su orden de catálogo; después
 * los secundarios en el orden guardado, con los nuevos al final.
 */
export function resolveHomeLayout(
  functionCode: HomeFunctionCode,
  stored: StoredHomeLayout | null
): HomeWidgetLayout[] {
  const catalog = HOME_WIDGETS[functionCode] ?? HOME_WIDGETS.GENERAL;
  const locked = catalog.filter((widget) => widget.locked);
  const optional = catalog.filter((widget) => !widget.locked);
  const orderedIds = stored?.order.filter((id) => optional.some((widget) => widget.id === id)) ?? [];
  const ordered = [
    ...orderedIds.map((id) => optional.find((widget) => widget.id === id)!),
    ...optional.filter((widget) => !orderedIds.includes(widget.id))
  ];
  const hidden = new Set(stored?.hidden ?? []);
  return [
    ...locked.map((widget) => ({ ...widget, hidden: false })),
    ...ordered.map((widget) => ({ ...widget, hidden: hidden.has(widget.id) }))
  ];
}

export function serializeHomeLayout(layout: HomeWidgetLayout[]): StoredHomeLayout {
  const optional = layout.filter((widget) => !widget.locked);
  return {
    order: optional.map((widget) => widget.id),
    hidden: optional.filter((widget) => widget.hidden).map((widget) => widget.id)
  };
}

/** Oculta o muestra un secundario. Un fijo no cambia. */
export function toggleHomeWidget(layout: HomeWidgetLayout[], id: string): HomeWidgetLayout[] {
  return layout.map((widget) =>
    widget.id === id && !widget.locked ? { ...widget, hidden: !widget.hidden } : widget
  );
}

/** Mueve un secundario un puesto; nunca por delante de un fijo. */
export function moveHomeWidget(
  layout: HomeWidgetLayout[],
  id: string,
  direction: -1 | 1
): HomeWidgetLayout[] {
  const index = layout.findIndex((widget) => widget.id === id);
  if (index < 0 || layout[index].locked) return layout;
  const target = index + direction;
  if (target < 0 || target >= layout.length || layout[target].locked) return layout;
  const next = [...layout];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
