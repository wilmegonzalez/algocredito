import { loanWorkflow } from './loan-next-step';

describe('siguiente paso de un préstamo', () => {
  const can = { canApprove: true, canDisburse: true, canRegisterPayment: true, canEdit: true };

  it('aprobado con requisitos pendientes: dice cuáles y lleva a completarlos', () => {
    const view = loanWorkflow({ id: 'l1', status: 'APPROVED_PENDING_DOCUMENTS', missingRequirements: ['PRODUCT_GUARANTEES', 'SIGNED_CONTRACT'] }, can);
    expect(view.nextStep).toContain('Garantías requeridas por el producto');
    expect(view.nextStep).toContain('Contrato firmado');
    expect(view.action?.route).toBe('/prestamos/l1/operaciones');
  });

  it('listo para desembolsar sin permiso: la acción se ve bloqueada con motivo', () => {
    const view = loanWorkflow({ id: 'l1', status: 'READY_FOR_DISBURSEMENT' }, { ...can, canDisburse: false });
    expect(view.action?.blockedReason).toContain('permiso de desembolsar');
    const allowed = loanWorkflow({ id: 'l1', status: 'READY_FOR_DISBURSEMENT' }, can);
    expect(allowed.action?.code).toBe('DISBURSE');
  });

  it('pendiente de aprobación espera a alguien; devuelto y rechazado enseñan el motivo', () => {
    expect(loanWorkflow({ id: 'l1', status: 'PENDING_APPROVAL' }, { ...can, canApprove: false }).waiting).toContain('Aprobación');
    expect(loanWorkflow({ id: 'l1', status: 'RETURNED_FOR_CORRECTION', statusReason: 'Falta el aval.' }, can).reason).toBe('Falta el aval.');
    expect(loanWorkflow({ id: 'l1', status: 'REJECTED', statusReason: 'Capacidad de pago.' }, can).tone).toBe('NEGATIVE');
  });

  it('a quien creó la solicitud no le ofrece aprobar: la revisa otra persona', () => {
    const view = loanWorkflow(
      { id: 'l1', status: 'PENDING_APPROVAL' },
      { ...can, canApprove: false, awaitingOtherReviewer: true }
    );
    expect(view.action).toBeNull();
    expect(view.waiting).toContain('Requiere revisión por otro usuario');
  });

  it('activo con saldo ofrece registrar pago; saldado no pide nada', () => {
    expect(loanWorkflow({ id: 'l1', status: 'ACTIVE', balance: 100 }, can).action?.query).toEqual({ loanId: 'l1' });
    expect(loanWorkflow({ id: 'l1', status: 'PAID' }, can).action).toBeNull();
  });

  it('permite cobrar el último centavo y respeta el permiso', () => {
    expect(loanWorkflow({ id: 'l1', status: 'ACTIVE', balance: 0.01 }, can).action?.query)
      .toEqual({ loanId: 'l1' });
    expect(loanWorkflow({ id: 'l1', status: 'ACTIVE', balance: 0 }, can).action).toBeNull();
    expect(loanWorkflow({ id: 'l1', status: 'ACTIVE', balance: 0.01 },
      { ...can, canRegisterPayment: false }).action).toBeNull();
  });
});
