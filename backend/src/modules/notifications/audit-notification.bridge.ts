import type { PoolClient } from 'pg';
import { enqueueNotificationEvent, type NotificationEvent } from './notification-events.js';

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function amountText(metadata: Record<string, unknown>): string {
  const amount = typeof metadata.amount === 'number' ? metadata.amount.toFixed(2) : '';
  return [text(metadata.currency), amount].filter(Boolean).join(' ');
}

export async function enqueueNotificationFromAudit(
  client: PoolClient,
  auditId: string,
  tenantId: string,
  actorUserId: string,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown>
): Promise<void> {
  let event: Omit<NotificationEvent, 'tenantId' | 'deduplicationKey'> | null = null;
  const loanId = text(metadata.loanId) || (entityType === 'loan' ? entityId : '');

  if (action === 'PAYMENT_RECEIVED' || action === 'PRINCIPAL_PREPAYMENT') {
    event = {
      eventType: 'PAYMENT_RECEIVED',
      aggregateType: 'payment',
      aggregateId: entityId,
      actorUserId,
      title: 'Pago recibido',
      // Un abono a capital no es un pago de cuota: el aviso lo nombra.
      body: `Se confirmó ${action === 'PRINCIPAL_PREPAYMENT' ? 'un abono a capital' : 'un pago'}`
        + `${amountText(metadata) ? ` de ${amountText(metadata)}` : ''}.`,
      resourceType: 'payment',
      resourceId: entityId,
      actionUrl: '/pagos',
      metadata: { ...metadata, loanId }
    };
  } else if (action === 'LOAN_APPROVED' || action === 'LOAN_AUTO_APPROVED') {
    event = {
      eventType: 'LOAN_APPROVED', aggregateType: 'loan', aggregateId: entityId,
      actorUserId, title: 'Préstamo aprobado',
      body: 'La solicitud de préstamo fue aprobada.',
      resourceType: 'loan', resourceId: entityId,
      actionUrl: `/prestamos/${entityId}`, metadata
    };
  } else if (action === 'LOAN_REJECTED') {
    event = {
      eventType: 'LOAN_REJECTED', aggregateType: 'loan', aggregateId: entityId,
      actorUserId, title: 'Préstamo rechazado',
      body: 'La solicitud de préstamo fue rechazada.',
      resourceType: 'loan', resourceId: entityId,
      actionUrl: `/prestamos/${entityId}`, metadata
    };
  } else if (
    action === 'CLIENT_RETURNED_FOR_CORRECTION'
    || action === 'CLIENT_REJECTED'
  ) {
    event = {
      eventType: 'LOAN_RETURNED', aggregateType: 'client', aggregateId: entityId,
      actorUserId, title: 'Solicitud de cliente requiere atención',
      body: action === 'CLIENT_REJECTED'
        ? 'La solicitud del cliente fue rechazada.'
        : 'La solicitud fue devuelta para corrección.',
      resourceType: 'client', resourceId: entityId,
      actionUrl: `/clientes/${entityId}`, metadata
    };
  } else if (
    action === 'LOAN_STATUS_CHANGED'
    && text(metadata.newStatus) === 'APPROVED_PENDING_DOCUMENTS'
  ) {
    event = {
      eventType: 'DOCUMENTS_PENDING', aggregateType: 'loan', aggregateId: entityId,
      actorUserId, title: 'Documentos pendientes',
      body: 'El préstamo está aprobado, pero todavía faltan requisitos documentales.',
      resourceType: 'loan', resourceId: entityId,
      actionUrl: `/prestamos/${entityId}/operaciones`, metadata
    };
  } else if (action === 'LOAN_CONTRACT_GENERATED') {
    const contractLoanId = text(metadata.loanId);
    if (contractLoanId) {
      event = {
        eventType: 'CONTRACT_AVAILABLE', aggregateType: 'loan_contract',
        aggregateId: entityId, actorUserId, title: 'Contrato disponible',
        body: 'Se generó una nueva versión del contrato del préstamo.',
        resourceType: 'loan', resourceId: contractLoanId,
        actionUrl: `/prestamos/${contractLoanId}`, metadata
      };
    }
  } else if (action === 'LOAN_DISBURSED') {
    event = {
      eventType: 'LOAN_DISBURSED', aggregateType: 'loan', aggregateId: entityId,
      actorUserId, title: 'Desembolso realizado',
      body: 'El desembolso del préstamo fue confirmado.',
      resourceType: 'loan', resourceId: entityId,
      actionUrl: `/prestamos/${entityId}`, metadata
    };
  } else if (action === 'PASSWORD_CHANGED' || action === 'MEMBER_PASSWORD_RESET') {
    let affectedUserId = action === 'PASSWORD_CHANGED' ? actorUserId : '';
    if (action === 'MEMBER_PASSWORD_RESET' && entityType === 'membership') {
      const membership = await client.query(
        `SELECT user_id FROM memberships WHERE tenant_id = $1 AND id = $2`,
        [tenantId, entityId]
      );
      affectedUserId = membership.rows[0]?.user_id ?? '';
    }
    event = {
      eventType: 'PASSWORD_CHANGED', aggregateType: entityType,
      aggregateId: entityId, actorUserId, affectedUserId: affectedUserId || null,
      title: action === 'PASSWORD_CHANGED'
        ? 'Contraseña actualizada'
        : 'Contraseña restablecida',
      body: 'La contraseña de acceso fue modificada. Revisa tus sesiones si no reconoces este cambio.',
      resourceType: 'profile', resourceId: affectedUserId || null,
      actionUrl: '/perfil', metadata
    };
  } else if ([
    'MFA_ENABLED', 'MFA_DISABLED', 'MFA_FACTOR_REPLACED',
    'MFA_ADMINISTRATIVE_RESET', 'MFA_RECOVERY_CODES_REGENERATED'
  ].includes(action)) {
    const affectedUserId = text(metadata.affectedUserId) || actorUserId;
    event = {
      eventType: 'MFA_CHANGED', aggregateType: entityType,
      aggregateId: entityId, actorUserId, affectedUserId,
      title: 'Seguridad MFA modificada',
      body: 'La configuración de autenticación multifactor fue actualizada.',
      resourceType: 'profile', resourceId: affectedUserId,
      actionUrl: '/perfil', metadata: { action, ...metadata }
    };
  } else if (action === 'LOGIN_SUCCESS') {
    const deviceName = text(metadata.deviceName);
    event = {
      eventType: 'NEW_SESSION', aggregateType: 'user', aggregateId: entityId,
      actorUserId, affectedUserId: actorUserId,
      title: 'Nueva sesión iniciada',
      body: `Se inició una sesión nueva en tu cuenta${deviceName ? ` desde ${deviceName}` : ''}.`,
      resourceType: 'profile', resourceId: actorUserId,
      actionUrl: '/perfil', metadata
    };
  } else if (['ROLE_CREATED', 'ROLE_UPDATED', 'ROLE_DELETED'].includes(action)) {
    event = {
      eventType: 'ROLE_PERMISSIONS_CHANGED',
      aggregateType: 'role',
      aggregateId: entityId,
      actorUserId,
      title: 'Rol o permisos modificados',
      body: 'Se modificó la configuración de acceso de un rol.',
      resourceType: 'profile',
      resourceId: actorUserId,
      actionUrl: '/roles',
      metadata: { action, ...metadata }
    };
  } else if (action === 'PAYMENT_VOIDED') {
    event = {
      eventType: 'PAYMENT_REVERSED',
      aggregateType: 'payment',
      aggregateId: entityId,
      actorUserId,
      title: 'Pago anulado',
      body: 'Un pago confirmado fue anulado mediante una operación compensatoria.',
      resourceType: 'payment',
      resourceId: entityId,
      actionUrl: '/pagos',
      metadata: { action, ...metadata, loanId }
    };
  }

  if (!event) return;
  await enqueueNotificationEvent(client, {
    tenantId,
    deduplicationKey: `audit:${auditId}:${event.eventType}`,
    ...event
  });
}
