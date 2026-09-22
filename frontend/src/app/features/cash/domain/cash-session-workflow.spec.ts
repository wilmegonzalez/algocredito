import { cashSessionWorkflow, cashTransferWaiting } from './cash-session-workflow';

describe('estado y siguiente paso de una jornada', () => {
  const base = { isResponsible: false, hasApprovePermission: true, hasReviewPermission: true, hasOperatePermission: false };

  it('quien declaró el cierre no puede aprobarlo, y se le dice por qué', () => {
    const own = cashSessionWorkflow({ status: 'SUBMITTED' }, { ...base, isResponsible: true });
    expect(own.approveBlockedReason).toContain('otra persona');
    expect(own.waiting).toContain('oficial de caja');
    const other = cashSessionWorkflow({ status: 'SUBMITTED' }, base);
    expect(other.approveBlockedReason).toBe('');
    expect(other.nextStep).toContain('aprueba o rechaza');
  });

  it('rechazado enseña el motivo y el paso siguiente según quién mira', () => {
    const cashier = cashSessionWorkflow({ status: 'REJECTED', rejectionReason: 'Faltan 500 pesos.' }, { ...base, isResponsible: true });
    expect(cashier.reason).toBe('Faltan 500 pesos.');
    expect(cashier.nextStep).toContain('declara el cierre de nuevo');
    expect(cashSessionWorkflow({ status: 'REJECTED' }, base).nextStep).toContain('El cajero');
  });

  it('pendiente de fondo espera al oficial; cerrada no pide nada', () => {
    expect(cashSessionWorkflow({ status: 'PENDING_FUNDING' }, { ...base, isResponsible: true }).waiting).toContain('fondo inicial');
    expect(cashSessionWorkflow({ status: 'CLOSED' }, base).nextStep).toContain('cerrada');
  });

  it('un traslado dice qué espera con el nombre de la sucursal', () => {
    const transfer = { status: 'DISPATCHED', sourceBranchName: 'Principal', destinationBranchName: 'Sucursal Norte', requiresApproval: true };
    expect(cashTransferWaiting(transfer)).toBe('Esperando confirmación de recepción de Sucursal Norte.');
    expect(cashTransferWaiting({ ...transfer, status: 'APPROVED' })).toBe('Esperando despacho desde Principal.');
    expect(cashTransferWaiting({ ...transfer, status: 'REQUESTED' })).toBe('Esperando aprobación.');
    expect(cashTransferWaiting({ ...transfer, status: 'REJECTED', rejectionReason: 'Sin fondos' })).toContain('Sin fondos');
    expect(cashTransferWaiting({ ...transfer, status: 'RECONCILED' })).toBe('');
  });
});
