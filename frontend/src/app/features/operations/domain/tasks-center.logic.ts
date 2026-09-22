import type { StatusTone } from '../../../shared/ui/status-badge.component';
import type { TaskFilter, TaskPriority, TaskStatus, UnifiedTask, UnifiedTasks } from '../models/operations.models';

/**
 * Presentación del centro único de tareas.
 *
 * Funciones puras: etiquetas, tonos y pestañas. El orden, el alcance y el
 * estado de cada tarea los decide el servidor a partir de hechos reales.
 */

export const TASK_FILTERS: readonly { value: TaskFilter; label: string }[] = [
  { value: 'ALL', label: 'Todas' },
  { value: 'PENDING', label: 'Pendientes' },
  { value: 'URGENT', label: 'Urgentes' },
  { value: 'OVERDUE', label: 'Vencidas' },
  { value: 'COMPLETED', label: 'Completadas' }
];

export function filterCount(tasks: UnifiedTasks | null, filter: TaskFilter): number {
  if (!tasks) return 0;
  const key = filter.toLowerCase() as keyof UnifiedTasks['counts'];
  return tasks.counts[key] ?? 0;
}

export function statusLabel(status: TaskStatus): string {
  return ({
    PENDING: 'Pendiente',
    URGENT: 'Urgente',
    OVERDUE: 'Vencida',
    COMPLETED: 'Completada'
  } as const)[status];
}

export function statusTone(status: TaskStatus): StatusTone {
  return ({
    PENDING: 'INFO',
    URGENT: 'WARNING',
    OVERDUE: 'NEGATIVE',
    COMPLETED: 'POSITIVE'
  } as const)[status];
}

export function priorityLabel(priority: TaskPriority): string {
  return ({ LOW: 'Baja', NORMAL: 'Normal', HIGH: 'Alta', CRITICAL: 'Crítica' } as const)[priority];
}

/**
 * Vencimiento en palabras: «Vence hoy», «Hace 3 días», «Vence en 2 días».
 * Una aprobación no vence: lleva días esperando.
 */
export function dueLabel(task: Pick<UnifiedTask, 'daysOverdue' | 'dueDate' | 'status' | 'completedAt'>): string {
  if (task.status === 'COMPLETED') return 'Completada';
  if (task.daysOverdue === null) return 'Sin fecha';
  if (task.daysOverdue < 0) {
    const days = Math.abs(task.daysOverdue);
    return days === 1 ? 'Vence mañana' : `Vence en ${days} días`;
  }
  if (task.daysOverdue === 0) return task.dueDate ? 'Vence hoy' : 'Hoy';
  const waiting = task.dueDate ? 'Venció hace' : 'Espera desde hace';
  return task.daysOverdue === 1 ? `${waiting} 1 día` : `${waiting} ${task.daysOverdue} días`;
}

/** Mensaje del vacío según la pestaña y el alcance. */
export function emptyCopy(filter: TaskFilter, mine: boolean): { title: string; body: string } {
  if (filter === 'COMPLETED') {
    return { title: 'Nada completado todavía', body: 'Las tareas de agenda que completes en los últimos 30 días aparecerán aquí.' };
  }
  if (filter === 'OVERDUE') return { title: 'Nada vencido', body: 'No tienes tareas fuera de plazo.' };
  if (filter === 'URGENT') return { title: 'Nada urgente', body: 'No hay tareas que venzan hoy ni asuntos críticos.' };
  return mine
    ? { title: 'Tu cartera está al día', body: 'No hay nada pendiente en lo que tienes asignado. Puedes ampliar a todo tu alcance.' }
    : { title: 'Todo al día', body: 'No hay tareas pendientes en tu alcance.' };
}

/** Los parámetros de la ruta de acción, listos para `routerLink`. */
export function actionQuery(task: Pick<UnifiedTask, 'action'>): Record<string, string> {
  return task.action.query ?? {};
}
