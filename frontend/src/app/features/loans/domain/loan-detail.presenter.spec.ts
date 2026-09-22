import type { Installment } from '../models/loans.models';
import {
  approvalProgress,
  installmentStatusLabel,
  isApprovableLoanStatus,
  isEditableLoanStatus,
  loanActionTitle
} from './loan-detail.presenter';

describe('loan detail presenter', () => {
  it('mantiene las transiciones visuales autorizadas', () => {
    expect(isEditableLoanStatus('PENDING_APPROVAL')).toBeTrue();
    expect(isEditableLoanStatus('DISBURSED')).toBeFalse();
    expect(isApprovableLoanStatus('DRAFT')).toBeTrue();
    expect(isApprovableLoanStatus('READY_FOR_DISBURSEMENT')).toBeFalse();
  });

  it('traduce acciones y prioriza mora en la cuota', () => {
    expect(loanActionTitle('DISBURSE')).toBe('Confirmar desembolso');
    expect(installmentStatusLabel({
      status: 'PARTIAL',
      isOverdue: true
    } as Installment)).toBe('VENCIDA');
  });

  it('acepta únicamente progreso de aprobación tipado', () => {
    expect(approvalProgress({ approvalProgress: { approvals: 1, required: 2 } }))
      .toEqual({ approvals: 1, required: 2 });
    expect(approvalProgress({ approvalProgress: { approvals: '1', required: 2 } }))
      .toBeNull();
  });
});
