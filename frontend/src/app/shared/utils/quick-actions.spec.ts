import {
  allowedActions,
  clientQuickActions,
  loanQuickActions
} from './quick-actions';

describe('acciones rápidas de las fichas', () => {
  it('un cliente aprobado y activo puede operar', () => {
    const actions = clientQuickActions({
      clientId: 'c1', status: 'ACTIVE', approvalStatus: 'APPROVED'
    });

    expect(actions.find((a) => a.label === 'Crear préstamo')?.disabledReason)
      .toBeUndefined();
    expect(actions.find((a) => a.label === 'Registrar pago')?.disabledReason)
      .toBeUndefined();
  });

  it('un cliente sin aprobar explica por qué no se puede', () => {
    const actions = clientQuickActions({
      clientId: 'c1', status: 'ACTIVE', approvalStatus: 'PENDING_APPROVAL'
    });

    // La acción sigue visible con su motivo: que desaparezca deja al usuario
    // buscando algo que no está.
    expect(actions.find((a) => a.label === 'Crear préstamo')?.disabledReason)
      .toContain('no está aprobado');
    // Consultar nunca se bloquea.
    expect(actions.find((a) => a.label === 'Ver préstamos')?.disabledReason)
      .toBeUndefined();
  });

  it('un préstamo sin desembolsar no admite cobros', () => {
    const actions = loanQuickActions({
      loanId: 'l1', clientId: 'c1', status: 'PENDING_APPROVAL'
    });

    expect(actions.find((a) => a.label === 'Registrar pago')?.disabledReason)
      .toContain('no se ha desembolsado');
    expect(actions.find((a) => a.label === 'Abono a capital')?.disabledReason)
      .toBeTruthy();
    expect(actions.find((a) => a.label === 'Ver amortización')?.disabledReason)
      .toBeUndefined();
  });

  it('un préstamo liquidado lo dice con sus palabras', () => {
    const actions = loanQuickActions({
      loanId: 'l1', clientId: 'c1', status: 'PAID'
    });

    expect(actions.find((a) => a.label === 'Liquidar préstamo')?.disabledReason)
      .toContain('ya está liquidado');
  });

  it('un préstamo activo o en mora admite cobro y reestructuración', () => {
    for (const status of ['DISBURSED', 'ACTIVE', 'DEFAULTED']) {
      const actions = loanQuickActions({ loanId: 'l1', clientId: 'c1', status });
      expect(actions.find((a) => a.label === 'Registrar pago')?.disabledReason)
        .withContext(status).toBeUndefined();
      expect(actions.find((a) => a.label === 'Refinanciar')?.disabledReason)
        .withContext(status).toBeUndefined();
    }
  });

  it('sin permiso, la acción desaparece del todo', () => {
    const actions = allowedActions(
      clientQuickActions({
        clientId: 'c1', status: 'ACTIVE', approvalStatus: 'APPROVED'
      }),
      (permission) => permission === 'loans.view'
    );

    expect(actions.map((a) => a.label)).toEqual(['Ver préstamos']);
  });

  it('cada acción lleva a una ruta, nunca ejecuta lógica financiera', () => {
    const actions = [
      ...clientQuickActions({
        clientId: 'c1', status: 'ACTIVE', approvalStatus: 'APPROVED'
      }),
      ...loanQuickActions({ loanId: 'l1', clientId: 'c1', status: 'ACTIVE' })
    ];

    for (const action of actions) {
      expect(action.route.startsWith('/')).withContext(action.label).toBeTrue();
      expect(action.permission).withContext(action.label).toBeTruthy();
    }
  });

  it('volver a la ficha se conserva al saltar a otra pantalla', () => {
    const actions = loanQuickActions({
      loanId: 'l1', clientId: 'c1', status: 'ACTIVE'
    });
    const payment = actions.find((a) => a.label === 'Registrar pago');

    expect(payment?.queryParams?.['returnTo']).toBe('/prestamos/l1');
  });
});
