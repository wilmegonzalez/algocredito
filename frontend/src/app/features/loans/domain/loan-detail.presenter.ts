import type {
  Installment,
  LoanDocument,
  LoanPaymentHistory
} from '../models/loans.models';
import { paymentTypeLabel } from '../../../shared/utils/ui-language';

export type LoanActionMode =
  | 'APPROVE'
  | 'REJECT'
  | 'DISBURSE'
  | 'SIGN'
  | 'EDIT';

const EDITABLE_STATUSES = new Set([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED_PENDING_DOCUMENTS',
  'READY_FOR_DISBURSEMENT'
]);

export function isEditableLoanStatus(status?: string): boolean {
  return Boolean(status && EDITABLE_STATUSES.has(status));
}

export function isApprovableLoanStatus(status?: string): boolean {
  return status === 'DRAFT' || status === 'PENDING_APPROVAL';
}

export function loanActionTitle(mode: LoanActionMode | null): string {
  if (!mode) return '';
  return {
    APPROVE: 'Aprobar crédito',
    REJECT: 'Rechazar crédito',
    DISBURSE: 'Confirmar desembolso',
    SIGN: 'Registrar firma',
    EDIT: 'Modificar términos'
  }[mode];
}

export function approvalProgress(
  result: unknown
): { approvals: number; required: number } | null {
  if (typeof result !== 'object' || result === null || !('approvalProgress' in result)) {
    return null;
  }
  const progress = result.approvalProgress;
  if (
    typeof progress !== 'object'
    || progress === null
    || !('approvals' in progress)
    || !('required' in progress)
    || typeof progress.approvals !== 'number'
    || typeof progress.required !== 'number'
  ) {
    return null;
  }
  return { approvals: progress.approvals, required: progress.required };
}

export function loanDocumentTypeLabel(value: LoanDocument['source']): string {
  return {
    GENERATED_CONTRACT: 'Contrato original',
    SIGNED_CONTRACT: 'Contrato firmado',
    ADDENDUM: 'Adenda',
    ADDITIONAL: 'Documento adicional'
  }[value];
}

export function installmentStatusLabel(item: Installment): string {
  if (item.isOverdue) return 'VENCIDA';
  return {
    PENDING: 'PENDIENTE',
    PARTIAL: 'PARCIAL',
    PAID: 'PAGADA'
  }[item.status] ?? item.status;
}

export function loanPaymentMethodLabel(value: string): string {
  return {
    CASH: 'Efectivo',
    TRANSFER: 'Transferencia',
    CARD: 'Tarjeta',
    OTHER: 'Otro'
  }[value] ?? value;
}

export function loanPaymentTypeLabel(payment: LoanPaymentHistory): string {
  if (payment.paymentType !== 'PRINCIPAL') {
    return paymentTypeLabel(payment.paymentType);
  }
  return payment.principalStrategy === 'REDUCE_TERM'
    ? 'Capital · reducir plazo'
    : 'Capital · reducir cuota';
}
