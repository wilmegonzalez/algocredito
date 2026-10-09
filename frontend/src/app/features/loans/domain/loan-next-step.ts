import type { WorkflowAction } from '../../../shared/ui/workflow-status.component';
import type { StatusTone } from '../../../shared/ui/status-badge.component';
import { requirementLabel } from '../../../shared/utils/ui-language';

/**
 * Qué toca ahora en un préstamo, según su estado real.
 *
 * Lee el estado, el motivo guardado y los requisitos que faltan; no
 * decide reglas (esas viven en el servidor), solo las cuenta en palabras y
 * ofrece la acción que corresponde a quien tiene permiso. Si la acción
 * existe pero no procede, dice por qué.
 */
export interface LoanWorkflowInput {
  status: string;
  statusReason?: string | null;
  missingRequirements?: readonly string[];
  balance?: number;
  id: string;
}

export interface LoanWorkflowPermissions {
  canApprove: boolean;
  /** Tiene el permiso, pero creó la solicitud: la revisa otra persona. */
  awaitingOtherReviewer?: boolean;
  /**
   * Por qué no puede aprobar, en palabras del motivo que decidió el backend
   * (creador, editor de condiciones o falta de constancia).
   */
  reviewNotice?: string;
  canDisburse: boolean;
  canRegisterPayment: boolean;
  canEdit: boolean;
}

export interface LoanWorkflowView {
  tone: StatusTone;
  reason: string;
  waiting: string;
  nextStep: string;
  action: WorkflowAction | null;
}

export function loanWorkflow(loan: LoanWorkflowInput, can: LoanWorkflowPermissions): LoanWorkflowView {
  const missing = (loan.missingRequirements ?? []).map(requirementLabel);
  const reason = loan.statusReason?.trim() ?? '';
  switch (loan.status) {
    case 'DRAFT':
      return {
        tone: 'INFO', reason: '', waiting: '',
        nextStep: 'Completa la solicitud y envíala a aprobación.',
        action: can.canEdit ? { label: 'Completar solicitud', code: 'EDIT' } : null
      };
    case 'RETURNED_FOR_CORRECTION':
      return {
        tone: 'WARNING', reason, waiting: '',
        nextStep: 'Corrige lo indicado y vuelve a enviar la solicitud.',
        action: can.canEdit ? { label: 'Corregir solicitud', code: 'EDIT' } : null
      };
    case 'PENDING_APPROVAL':
      return {
        tone: 'WARNING', reason: '',
        waiting: can.reviewNotice
          || (can.awaitingOtherReviewer
            ? 'Requiere revisión por otro usuario: quien crea la solicitud no la aprueba.'
            : 'Aprobación por una persona con permiso de aprobar créditos.'),
        nextStep: can.canApprove ? 'Revisa la solicitud y apruébala o recházala.' : '',
        action: can.canApprove ? { label: 'Aprobar crédito', code: 'APPROVE' } : null
      };
    case 'APPROVED':
    case 'APPROVED_PENDING_DOCUMENTS':
      return {
        tone: 'WARNING', reason: '', waiting: '',
        nextStep: missing.length
          ? `Completa lo pendiente para poder desembolsar: ${missing.join(', ')}.`
          : 'Completa el expediente para poder desembolsar.',
        action: { label: 'Completar requisitos', route: `/prestamos/${loan.id}/operaciones` }
      };
    case 'READY_FOR_DISBURSEMENT':
      return {
        tone: 'POSITIVE', reason: '', waiting: '',
        nextStep: 'El expediente está completo. Confirma el desembolso para activar el préstamo.',
        action: can.canDisburse
          ? { label: 'Confirmar desembolso', code: 'DISBURSE' }
          : { label: 'Confirmar desembolso', blockedReason: 'Solo una persona con permiso de desembolsar puede confirmarlo.' }
      };
    case 'DISBURSED':
    case 'ACTIVE':
      return {
        tone: 'POSITIVE', reason: '', waiting: '',
        nextStep: (loan.balance ?? 1) > 0
          ? 'Registra los cobros a medida que el cliente paga sus cuotas.'
          : 'El saldo está en cero: al confirmar el último pago el préstamo queda saldado.',
        action: can.canRegisterPayment && (loan.balance ?? 1) > 0
          ? { label: 'Registrar pago', route: '/pagos', query: { loanId: loan.id } }
          : null
      };
    case 'PAID':
      return { tone: 'POSITIVE', reason: '', waiting: '', nextStep: 'Préstamo saldado. No requiere más acciones.', action: null };
    case 'REJECTED':
      return { tone: 'NEGATIVE', reason, waiting: '', nextStep: 'La solicitud fue rechazada. Si procede, registra una solicitud nueva.', action: null };
    case 'CANCELED':
    case 'CANCELLED':
      return { tone: 'NEUTRAL', reason, waiting: '', nextStep: '', action: null };
    case 'DEFAULTED':
      return {
        tone: 'NEGATIVE', reason, waiting: '',
        nextStep: 'Gestiona el cobro de las cuotas vencidas o evalúa una reestructuración.',
        action: { label: 'Ver cobranza', route: '/cobranza', query: { filtro: 'vencidas' } }
      };
    default:
      return { tone: 'INFO', reason, waiting: '', nextStep: '', action: null };
  }
}
