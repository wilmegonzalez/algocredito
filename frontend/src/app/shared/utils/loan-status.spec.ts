import {
  DISBURSED_LOAN_STATUSES,
  LIVE_LOAN_STATUSES,
  isLiveLoanStatus
} from './loan-status';

/**
 * La lista replica la del backend. Si se separan, la pantalla ofrece cobrar
 * un préstamo que el servidor ya no admite y el cobro falla al enviarse.
 */
describe('estados de préstamo', () => {
  it('vivo es el préstamo con dinero fuera y deuda reclamable', () => {
    expect(LIVE_LOAN_STATUSES).toEqual(['DISBURSED', 'ACTIVE', 'DEFAULTED']);
    expect(isLiveLoanStatus('ACTIVE')).toBeTrue();
    expect(isLiveLoanStatus('DEFAULTED')).toBeTrue();
  });

  it('un préstamo cerrado o descartado no admite gestión', () => {
    // PAID importa: una reestructuración cancela el préstamo de origen sin
    // desactivar sus cuotas, y reclamarlas sería cobrar dos veces.
    for (const status of ['PAID', 'REJECTED', 'CANCELED', 'DRAFT',
      'PENDING_APPROVAL', 'READY_FOR_DISBURSEMENT']) {
      expect(isLiveLoanStatus(status)).withContext(status).toBeFalse();
    }
    expect(isLiveLoanStatus(null)).toBeFalse();
    expect(isLiveLoanStatus(undefined)).toBeFalse();
  });

  it('el universo desembolsado incluye los ya pagados', () => {
    // Un préstamo pagado formó cartera mientras existió: cuenta para la tasa
    // ponderada aunque no admita cobro.
    expect(DISBURSED_LOAN_STATUSES).toContain('PAID');
    for (const status of LIVE_LOAN_STATUSES) {
      expect(DISBURSED_LOAN_STATUSES).toContain(status);
    }
    expect(DISBURSED_LOAN_STATUSES.length).toBe(LIVE_LOAN_STATUSES.length + 1);
  });
});
