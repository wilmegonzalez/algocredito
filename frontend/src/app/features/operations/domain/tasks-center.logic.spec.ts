import { dueLabel, emptyCopy, filterCount, statusTone } from './tasks-center.logic';
import type { UnifiedTasks } from '../models/operations.models';

describe('centro de tareas: presentación', () => {
  it('el vencimiento se lee en palabras y distingue esperar de vencer', () => {
    expect(dueLabel({ daysOverdue: 0, dueDate: '2026-09-18', status: 'URGENT' })).toBe('Vence hoy');
    expect(dueLabel({ daysOverdue: 3, dueDate: '2026-09-15', status: 'OVERDUE' })).toBe('Venció hace 3 días');
    expect(dueLabel({ daysOverdue: 1, dueDate: '2026-09-17', status: 'OVERDUE' })).toBe('Venció hace 1 día');
    expect(dueLabel({ daysOverdue: -2, dueDate: '2026-09-20', status: 'PENDING' })).toBe('Vence en 2 días');
    // Una aprobación no vence: lleva días esperando.
    expect(dueLabel({ daysOverdue: 4, dueDate: null, status: 'PENDING' })).toBe('Espera desde hace 4 días');
    expect(dueLabel({ daysOverdue: null, dueDate: null, status: 'PENDING' })).toBe('Sin fecha');
    expect(dueLabel({ daysOverdue: 9, dueDate: '2026-09-01', status: 'COMPLETED', completedAt: 'x' })).toBe('Completada');
  });

  it('cada estado tiene un tono y nunca solo el color', () => {
    expect(statusTone('OVERDUE')).toBe('NEGATIVE');
    expect(statusTone('URGENT')).toBe('WARNING');
    expect(statusTone('PENDING')).toBe('INFO');
    expect(statusTone('COMPLETED')).toBe('POSITIVE');
  });

  it('las pestañas cuentan con los totales del servidor', () => {
    const tasks = { counts: { all: 7, pending: 3, urgent: 2, overdue: 2, completed: 5 } } as UnifiedTasks;
    expect(filterCount(tasks, 'ALL')).toBe(7);
    expect(filterCount(tasks, 'OVERDUE')).toBe(2);
    expect(filterCount(null, 'ALL')).toBe(0);
  });

  it('el vacío explica el alcance y ofrece ampliarlo', () => {
    expect(emptyCopy('ALL', true).body).toContain('ampliar');
    expect(emptyCopy('ALL', false).title).toBe('Todo al día');
    expect(emptyCopy('COMPLETED', true).body).toContain('30 días');
  });
});
