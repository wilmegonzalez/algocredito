import {
  ageLabel,
  emptyMessage,
  groupAmount,
  itemSummary,
  itemUrgency,
  sortGroups
} from './work-inbox.logic';
import type { WorkInboxGroup, WorkInboxItem } from '../models/operations.models';

function item(overrides: Partial<WorkInboxItem> = {}): WorkInboxItem {
  return {
    code: 'OVERDUE_INSTALLMENTS',
    entityKind: 'INSTALLMENT',
    entityId: 'i1',
    clientId: 'c1',
    clientName: 'María Peña',
    loanId: 'l1',
    loanNumber: 'PRE-001',
    branchId: 'b1',
    branchName: 'Central',
    amount: 1240,
    currency: 'DOP',
    referenceDate: '2026-07-18',
    daysOverdue: 30,
    assignedToUserId: 'u1',
    route: '/prestamos/l1',
    ...overrides
  };
}

function group(overrides: Partial<WorkInboxGroup> = {}): WorkInboxGroup {
  return {
    code: 'OVERDUE_INSTALLMENTS',
    title: 'Cuotas vencidas',
    severity: 'CRITICAL',
    items: [item()],
    ...overrides
  };
}

describe('bandeja de trabajo', () => {
  it('lo crítico va primero y, a igual severidad, lo más numeroso', () => {
    const ordered = sortGroups([
      group({ code: 'A', severity: 'INFO', items: [item()] }),
      group({ code: 'B', severity: 'WARNING', items: [item()] }),
      group({ code: 'C', severity: 'CRITICAL', items: [item()] }),
      group({ code: 'D', severity: 'WARNING', items: [item(), item(), item()] })
    ]);

    expect(ordered.map((entry) => entry.code)).toEqual(['C', 'D', 'B', 'A']);
  });

  it('la antigüedad se dice en palabras, no en fechas', () => {
    expect(ageLabel(0)).toBe('Vence hoy');
    expect(ageLabel(1)).toBe('Hace 1 día');
    expect(ageLabel(47)).toBe('Hace 47 días');
    expect(ageLabel(-1)).toBe('Vence mañana');
    expect(ageLabel(-5)).toBe('Vence en 5 días');
    expect(ageLabel(null)).toBe('');
  });

  it('un atraso de un mes no se ve igual que uno de dos días', () => {
    expect(itemUrgency({ daysOverdue: 30 })).toBe('CRITICAL');
    expect(itemUrgency({ daysOverdue: 60 })).toBe('CRITICAL');
    expect(itemUrgency({ daysOverdue: 2 })).toBe('LATE');
    expect(itemUrgency({ daysOverdue: -3 })).toBe('SOON');
    expect(itemUrgency({ daysOverdue: null })).toBe('NONE');
  });

  it('el total del grupo ignora las filas sin importe', () => {
    expect(groupAmount(group({
      items: [item({ amount: 1000 }), item({ amount: 240 })]
    }))).toBe(1240);
    // Los clientes por aprobar no tienen importe: no se inventa un cero.
    expect(groupAmount(group({
      items: [item({ amount: null }), item({ amount: null })]
    }))).toBeNull();
    expect(groupAmount(group({
      items: [item({ amount: 500 }), item({ amount: null })]
    }))).toBe(500);
  });

  it('el resumen de una fila cabe en una línea', () => {
    expect(itemSummary(item())).toBe(
      'María Peña · PRE-001 · Central · Hace 30 días'
    );
    // Un cliente por aprobar no tiene préstamo.
    expect(itemSummary(item({ loanNumber: null, daysOverdue: null })))
      .toBe('María Peña · Central');
  });

  it('una bandeja vacía dice por qué está vacía', () => {
    // Que tu cartera esté al día no significa que la empresa lo esté.
    expect(emptyMessage(true).body).toContain('tu cartera');
    expect(emptyMessage(false).body).toContain('tu alcance');
  });

  /**
   * El caso que provocaba la contradicción: el panel de inicio contaba
   * tareas de todo el alcance y la bandeja, filtrada por cartera propia,
   * respondía «nada pendiente».
   */
  it('no dice que no hay nada cuando el trabajo es de otra persona', () => {
    const message = emptyMessage(true, 3);
    expect(message.title).toBe('Nada asignado a ti');
    expect(message.body).toContain('3 tareas');
    expect(message.offerWiderScope).toBeTrue();
  });

  it('una tarea ajena se cuenta en singular', () => {
    expect(emptyMessage(true, 1).body).toContain('1 tarea pendiente');
  });

  it('mirando todo el alcance no ofrece ampliarlo más', () => {
    expect(emptyMessage(false, 0).offerWiderScope).toBeFalse();
    expect(emptyMessage(false, 5).offerWiderScope).toBeFalse();
  });
});
