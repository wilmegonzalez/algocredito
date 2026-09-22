import type { WorkInboxGroup, WorkInboxItem } from '../models/operations.models';

/**
 * Cómo se presenta la bandeja de trabajo.
 *
 * Funciones puras: deciden orden y etiquetas, pero no consultan nada ni
 * calculan importes. Los datos y su alcance los resuelve el backend.
 */

/** Los grupos críticos van primero; dentro, lo más atrasado arriba. */
const SEVERITY_ORDER: Record<WorkInboxGroup['severity'], number> = {
  CRITICAL: 0,
  WARNING: 1,
  INFO: 2
};

export function sortGroups(
  groups: readonly WorkInboxGroup[]
): WorkInboxGroup[] {
  return [...groups].sort((left, right) => {
    const bySeverity = SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity];
    return bySeverity !== 0 ? bySeverity : right.items.length - left.items.length;
  });
}

/**
 * Antigüedad en palabras.
 *
 * «Hace 47 días» pesa más que una fecha: quien mira la bandeja necesita
 * saber qué lleva más tiempo esperando, no calcularlo.
 */
export function ageLabel(daysOverdue: number | null): string {
  if (daysOverdue === null) return '';
  if (daysOverdue < 0) {
    const days = Math.abs(daysOverdue);
    return days === 1 ? 'Vence mañana' : `Vence en ${days} días`;
  }
  if (daysOverdue === 0) return 'Vence hoy';
  return daysOverdue === 1 ? 'Hace 1 día' : `Hace ${daysOverdue} días`;
}

/**
 * Urgencia de una fila concreta.
 *
 * Un atraso de más de un mes no es lo mismo que uno de dos días, aunque
 * ambos estén en el grupo de vencidas.
 */
export function itemUrgency(
  item: Pick<WorkInboxItem, 'daysOverdue'>
): 'NONE' | 'SOON' | 'LATE' | 'CRITICAL' {
  if (item.daysOverdue === null) return 'NONE';
  if (item.daysOverdue < 0) return 'SOON';
  if (item.daysOverdue >= 30) return 'CRITICAL';
  return 'LATE';
}

/** Resumen de una fila en una línea, para lectores de pantalla y móvil. */
export function itemSummary(item: WorkInboxItem): string {
  const parts = [item.clientName];
  if (item.loanNumber) parts.push(item.loanNumber);
  parts.push(item.branchName);
  const age = ageLabel(item.daysOverdue);
  if (age) parts.push(age);
  return parts.join(' · ');
}

/** Total de un grupo, para decidir si merece la pena mostrar el importe. */
export function groupAmount(group: WorkInboxGroup): number | null {
  const amounts = group.items
    .map((item) => item.amount)
    .filter((amount): amount is number => typeof amount === 'number');
  if (!amounts.length) return null;
  return amounts.reduce((sum, amount) => sum + amount, 0);
}

/**
 * Mensaje cuando no hay nada que hacer.
 *
 * Cambia según el filtro: una bandeja vacía por cartera propia no significa
 * que la empresa no tenga trabajo, y decir lo contrario despistaría.
 */
export function emptyMessage(
  mine: boolean,
  scopeTotal = 0
): { title: string; body: string; offerWiderScope: boolean } {
  // Hay trabajo, pero no asignado a esta persona. Decir «nada pendiente»
  // aquí contradice al panel de inicio, que cuenta todo el alcance.
  if (mine && scopeTotal > 0) {
    return {
      title: 'Nada asignado a ti',
      body: scopeTotal === 1
        ? 'Hay 1 tarea pendiente en tu alcance, asignada a otra persona.'
        : `Hay ${scopeTotal} tareas pendientes en tu alcance, asignadas a otras personas.`,
      offerWiderScope: true
    };
  }
  return {
    title: 'Todo al día',
    body: mine
      ? 'No tienes tareas pendientes en tu cartera.'
      : 'No hay tareas pendientes en tu alcance.',
    offerWiderScope: false
  };
}

/**
 * Aviso sobre lo que esta pantalla no detalla.
 *
 * El panel de inicio también cuenta alertas del sistema, cuadres de caja y
 * trabajos en segundo plano. No son tareas sobre un cliente concreto, así
 * que se atienden en su propia pantalla y no aparecen aquí. Conviene
 * decirlo: si no, la diferencia de cifras parece un fallo.
 */
export const SYSTEM_WORK_NOTICE =
  'Las alertas del sistema, los cuadres de caja y los procesos en segundo '
  + 'plano se atienden desde sus propias pantallas.';
