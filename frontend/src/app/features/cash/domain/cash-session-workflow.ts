import type { StatusTone } from '../../../shared/ui/status-badge.component';

/**
 * Estado, motivo y siguiente paso de una jornada de caja, en palabras.
 *
 * No decide nada: las reglas viven en `canApproveCashDetail` y en el
 * servidor. Aquí solo se cuenta el punto en que está la jornada y, cuando
 * la persona tiene el permiso pero la regla se lo impide, por qué.
 */
export interface CashSessionWorkflowInput {
  status: string;
  responsibleUser?: string;
  rejectionReason?: string | null;
  reopenReason?: string | null;
  closingReason?: string | null;
}

export interface CashSessionWorkflowContext {
  isResponsible: boolean;
  hasApprovePermission: boolean;
  hasReviewPermission: boolean;
  hasOperatePermission: boolean;
}

export interface CashSessionWorkflowView {
  tone: StatusTone;
  reason: string;
  waiting: string;
  nextStep: string;
  /** Por qué no puede aprobar quien tiene el permiso. Vacío si sí puede. */
  approveBlockedReason: string;
}

export function cashSessionWorkflow(
  session: CashSessionWorkflowInput,
  context: CashSessionWorkflowContext
): CashSessionWorkflowView {
  const approveBlockedReason = context.hasApprovePermission && context.isResponsible
    && ['SUBMITTED', 'UNDER_REVIEW'].includes(session.status)
    ? 'Este cierre fue declarado por ti y la aprobación debe hacerla otra persona.'
    : '';
  const responsible = session.responsibleUser ? `de ${session.responsibleUser}` : 'del cajero';
  switch (session.status) {
    case 'PENDING_FUNDING':
      return {
        tone: 'WARNING', reason: '', approveBlockedReason,
        waiting: context.isResponsible ? 'La entrega del fondo inicial por el oficial de caja.' : `Que el cajero confirme el fondo inicial entregado.`,
        nextStep: context.isResponsible ? 'Cuando llegue la entrega, cuenta el efectivo y confírmala.' : ''
      };
    case 'OPEN':
    case 'REOPENED':
      return {
        tone: 'POSITIVE',
        reason: session.status === 'REOPENED' ? (session.reopenReason ?? '') : '',
        waiting: '',
        approveBlockedReason,
        nextStep: context.isResponsible
          ? 'Registra los cobros y movimientos del día. Al terminar, cuenta el efectivo y declara el cierre.'
          : `La jornada está en operación ${responsible}.`
      };
    case 'SUBMITTED':
      return {
        tone: 'WARNING', reason: '', approveBlockedReason,
        waiting: 'Revisión y aprobación del cierre por el oficial de caja.',
        nextStep: context.hasReviewPermission && !context.isResponsible
          ? 'Revisa la declaración contra el esperado y aprueba o rechaza el cierre.'
          : ''
      };
    case 'UNDER_REVIEW':
      return {
        tone: 'WARNING', reason: '', approveBlockedReason,
        waiting: 'Decisión del oficial de caja sobre el cierre.',
        nextStep: context.hasApprovePermission && !context.isResponsible
          ? 'Aprueba o rechaza el cierre. Con diferencias, resuélvelas o apruébalas como excepción.'
          : ''
      };
    case 'APPROVED':
      return {
        tone: 'INFO', reason: '', waiting: '', approveBlockedReason,
        nextStep: 'Cuadre aprobado. Devuelve el efectivo desde esta jornada si queda saldo pendiente. El oficial confirma la recepción y realiza el cierre definitivo.'
      };
    case 'REJECTED':
      return {
        tone: 'NEGATIVE', reason: session.rejectionReason ?? '', waiting: '', approveBlockedReason,
        nextStep: context.isResponsible
          ? 'Corrige lo indicado, vuelve a contar el efectivo y declara el cierre de nuevo.'
          : 'El cajero debe declarar el cierre de nuevo.'
      };
    case 'CLOSED':
      return { tone: 'NEUTRAL', reason: session.closingReason ?? '', waiting: '', nextStep: 'Jornada cerrada. No requiere más acciones.', approveBlockedReason: '' };
    case 'CANCELLED':
    case 'CANCELED':
      return { tone: 'NEUTRAL', reason: session.closingReason ?? '', waiting: '', nextStep: '', approveBlockedReason: '' };
    default:
      return { tone: 'INFO', reason: '', waiting: '', nextStep: '', approveBlockedReason: '' };
  }
}

/**
 * Qué espera un traslado en su estado actual, con nombre y apellido:
 * «Confirmación de recepción de Sucursal Norte», no «DISPATCHED».
 */
export function cashTransferWaiting(transfer: {
  status: string;
  sourceBranchName: string;
  destinationBranchName: string;
  requiresApproval?: boolean;
  rejectionReason?: string | null;
}): string {
  switch (transfer.status) {
    case 'REQUESTED':
      return transfer.requiresApproval ? 'Esperando aprobación.' : 'Esperando despacho.';
    case 'APPROVED':
      return `Esperando despacho desde ${transfer.sourceBranchName}.`;
    case 'DISPATCHED':
      return `Esperando confirmación de recepción de ${transfer.destinationBranchName}.`;
    case 'RECEIVED':
      return 'Recibido. Falta conciliar el traslado.';
    case 'REJECTED':
      return transfer.rejectionReason ? `Rechazado: ${transfer.rejectionReason}` : 'Rechazado.';
    default:
      return '';
  }
}
