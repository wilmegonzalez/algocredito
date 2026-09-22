import {
  NEVER_UNDOABLE_OPERATIONS,
  UNDOABLE_OPERATIONS,
  UNDO_WINDOW_SECONDS,
  isUndoable,
  undoNotice
} from './undo.logic';

describe('undo.logic', () => {
  it('admite deshacer solo en operaciones administrativas', () => {
    for (const operation of UNDOABLE_OPERATIONS) {
      expect(isUndoable(operation)).toBeTrue();
    }
  });

  it('nunca ofrece deshacer para pagos, desembolsos ni saldos', () => {
    for (const operation of NEVER_UNDOABLE_OPERATIONS) {
      expect(isUndoable(operation)).toBeFalse();
    }
  });

  it('mantiene ambas listas disjuntas', () => {
    const administrative = new Set<string>(UNDOABLE_OPERATIONS);
    for (const operation of NEVER_UNDOABLE_OPERATIONS) {
      expect(administrative.has(operation)).toBeFalse();
    }
  });

  it('rechaza cualquier operación desconocida', () => {
    expect(isUndoable('PAYMENT_REGISTERED')).toBeFalse();
    expect(isUndoable('CUALQUIER_COSA')).toBeFalse();
    expect(isUndoable('')).toBeFalse();
  });

  it('redacta el aviso en pasado, porque la operación ya se ejecutó', () => {
    expect(
      undoNotice({ operation: 'CLIENT_ARCHIVED', subject: 'Ana Pérez' })
    ).toBe('Ana Pérez pasó al archivo.');
    expect(
      undoNotice({ operation: 'CLIENT_RESTORED', subject: 'Ana Pérez' })
    ).toBe('Ana Pérez volvió al directorio.');
  });

  it('deja una ventana suficiente para reaccionar', () => {
    expect(UNDO_WINDOW_SECONDS).toBeGreaterThanOrEqual(5);
  });
});
