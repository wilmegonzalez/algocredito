import type { PoolClient } from 'pg';

export const REPORT_EXPORT_NOTICE = 'report-export';

export const NOTIFICATION_EVENT_TYPES = [
  'INSTALLMENT_DUE_SOON',
  'INSTALLMENT_OVERDUE',
  'PAYMENT_RECEIVED',
  'LOAN_APPROVED',
  'LOAN_REJECTED',
  'LOAN_RETURNED',
  'DOCUMENTS_PENDING',
  'CONTRACT_AVAILABLE',
  'LOAN_DISBURSED',
  'PASSWORD_CHANGED',
  'MFA_CHANGED',
  'NEW_SESSION',
  'ROLE_PERMISSIONS_CHANGED',
  'PAYMENT_REVERSED',
  'COLLECTION_TASK_DUE',
  'PAYMENT_PROMISE_DUE',
  'OPERATIONAL_ALERT'
] as const;

export type NotificationEventType = typeof NOTIFICATION_EVENT_TYPES[number];

/**
 * Tres bandejas, no una.
 *
 *   ACTION — pide algo de quien la recibe: una solicitud devuelta, un
 *            documento que falta, una promesa que vence, una alerta.
 *   INFO   — cuenta algo que pasó y no exige nada: un pago recibido, un
 *            préstamo aprobado, un desembolso hecho.
 *   SYSTEM — seguridad y administración de la cuenta.
 *
 * El contador «requiere tu acción» solo suma la primera. Mezclarlas es lo
 * que convierte las notificaciones en ruido que nadie lee.
 */
export type NotificationCategory = 'ACTION' | 'INFO' | 'SYSTEM';

export const NOTIFICATION_CATEGORIES: Readonly<Record<NotificationEventType, NotificationCategory>> = {
  INSTALLMENT_DUE_SOON: 'INFO',
  INSTALLMENT_OVERDUE: 'ACTION',
  PAYMENT_RECEIVED: 'INFO',
  LOAN_APPROVED: 'INFO',
  LOAN_REJECTED: 'ACTION',
  LOAN_RETURNED: 'ACTION',
  DOCUMENTS_PENDING: 'ACTION',
  CONTRACT_AVAILABLE: 'INFO',
  LOAN_DISBURSED: 'INFO',
  PASSWORD_CHANGED: 'SYSTEM',
  MFA_CHANGED: 'SYSTEM',
  NEW_SESSION: 'SYSTEM',
  ROLE_PERMISSIONS_CHANGED: 'SYSTEM',
  PAYMENT_REVERSED: 'ACTION',
  COLLECTION_TASK_DUE: 'ACTION',
  PAYMENT_PROMISE_DUE: 'ACTION',
  OPERATIONAL_ALERT: 'ACTION'
};

export function notificationCategory(eventType: string): NotificationCategory {
  return NOTIFICATION_CATEGORIES[eventType as NotificationEventType] ?? 'INFO';
}

export function eventTypesOf(category: NotificationCategory): NotificationEventType[] {
  return NOTIFICATION_EVENT_TYPES.filter((type) => NOTIFICATION_CATEGORIES[type] === category);
}
export const SYSTEM_MANDATORY_NOTIFICATION_EVENTS =
  new Set<NotificationEventType>([
    'PASSWORD_CHANGED',
    'MFA_CHANGED',
    'NEW_SESSION',
    'LOAN_DISBURSED',
    'ROLE_PERMISSIONS_CHANGED',
    'PAYMENT_REVERSED'
  ]);
export type NotificationAudience =
  | { type: 'OWNER' | 'ADMIN' | 'ASSIGNED_COLLECTOR' | 'AFFECTED_USER' | 'ACTOR' }
  | { type: 'ROLE'; roleId: string }
  | { type: 'USER'; userId: string };

export const NOTIFICATION_EVENT_CATALOG: Array<{
  eventType: NotificationEventType;
  label: string;
  description: string;
  defaultAudiences: NotificationAudience[];
  defaultAdvanceDays?: number;
}> = [
  { eventType: 'INSTALLMENT_DUE_SOON', label: 'Cuota próxima', description: 'Cuotas que vencerán dentro del período configurado.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }], defaultAdvanceDays: 3 },
  { eventType: 'INSTALLMENT_OVERDUE', label: 'Cuota vencida', description: 'Cuotas con saldo después de su vencimiento.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'PAYMENT_RECEIVED', label: 'Pago recibido', description: 'Pagos confirmados y abonos a capital.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'LOAN_APPROVED', label: 'Préstamo aprobado', description: 'Aprobaciones manuales o automáticas.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'LOAN_REJECTED', label: 'Préstamo rechazado', description: 'Solicitudes de préstamo rechazadas.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'LOAN_RETURNED', label: 'Solicitud devuelta', description: 'Clientes o solicitudes devueltos para corrección.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'DOCUMENTS_PENDING', label: 'Documentos pendientes', description: 'Préstamos aprobados con requisitos documentales incompletos.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'CONTRACT_AVAILABLE', label: 'Contrato disponible', description: 'Nuevo contrato generado para consulta o firma.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'LOAN_DISBURSED', label: 'Desembolso realizado', description: 'Desembolsos confirmados.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'PASSWORD_CHANGED', label: 'Contraseña cambiada', description: 'Cambios o restablecimientos de contraseña.', defaultAudiences: [{ type: 'AFFECTED_USER' }] },
  { eventType: 'MFA_CHANGED', label: 'MFA modificado', description: 'Activación, reemplazo o restablecimiento de MFA.', defaultAudiences: [{ type: 'AFFECTED_USER' }] },
  { eventType: 'NEW_SESSION', label: 'Nueva sesión', description: 'Inicio de sesión desde un navegador o dispositivo.', defaultAudiences: [{ type: 'AFFECTED_USER' }] },
  { eventType: 'ROLE_PERMISSIONS_CHANGED', label: 'Rol o permisos modificados', description: 'Cambios administrativos sobre roles y permisos.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }] },
  { eventType: 'PAYMENT_REVERSED', label: 'Pago anulado o revertido', description: 'Anulaciones y operaciones compensatorias sobre pagos.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' }] },
  { eventType: 'COLLECTION_TASK_DUE', label: 'Seguimiento de cobranza', description: 'Gestiones cuya próxima fecha de seguimiento llegó.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }], defaultAdvanceDays: 1 },
  { eventType: 'PAYMENT_PROMISE_DUE', label: 'Promesa próxima', description: 'Promesas de pago próximas o vencidas.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ASSIGNED_COLLECTOR' }], defaultAdvanceDays: 1 },
  { eventType: 'OPERATIONAL_ALERT', label: 'Alerta operativa', description: 'Alertas relevantes detectadas por los controles de operación.', defaultAudiences: [{ type: 'OWNER' }, { type: 'ADMIN' }] }
];

/**
 * Lo único de la metadata que viaja con una notificación.
 *
 * El aviso nace de la auditoría, pero no es la auditoría: la metadata de un
 * cobro lleva la ubicación exacta, la clave de idempotencia, el dispositivo y
 * la caja, y la de un rol la lista de permisos. Nada de eso hace falta para
 * avisar ni para navegar, y la ubicación exacta exige un permiso propio
 * (`geolocation.exact.view`). Se guarda y se devuelve solo esta lista.
 */
export const NOTIFICATION_METADATA_KEYS = [
  'loanId', 'amount', 'currency', 'paymentType', 'action', 'newStatus',
  // Sin `outstandingAmount`: el saldo encolado deja de ser cierto en cuanto
  // llega un pago, y el aviso no recalcula saldos.
  'severity', 'alertCode', 'installmentId', 'dueDate',
  'promiseId', 'promisedDate', 'collectionActionId', 'nextFollowUpDate'
] as const;

export function notificationMetadata(source: unknown): Record<string, unknown> {
  if (!source || typeof source !== 'object') return {};
  const record = source as Record<string, unknown>;
  return Object.fromEntries(NOTIFICATION_METADATA_KEYS
    .filter((key) => record[key] !== undefined)
    .map((key) => [key, record[key]]));
}

export interface NotificationEvent {
  tenantId: string;
  eventType: NotificationEventType;
  aggregateType: string;
  aggregateId?: string | null;
  actorUserId?: string | null;
  affectedUserId?: string | null;
  assignedUserId?: string | null;
  title: string;
  body: string;
  resourceType?: string | null;
  resourceId?: string | null;
  actionUrl?: string | null;
  metadata?: Record<string, unknown>;
  deduplicationKey: string;
}

export async function enqueueNotificationEvent(
  client: PoolClient,
  event: NotificationEvent
): Promise<void> {
  await client.query(
    `INSERT INTO notification_outbox (
       tenant_id, event_type, aggregate_type, aggregate_id,
       actor_user_id, affected_user_id, assigned_user_id,
       title, body, resource_type, resource_id, action_url,
       metadata, deduplication_key
     )
     VALUES (
       $1, $2, $3, $4, $5, $6, $7,
       $8, $9, $10, $11, $12, $13::jsonb, $14
     )
     ON CONFLICT (tenant_id, deduplication_key) DO NOTHING`,
    [
      event.tenantId,
      event.eventType,
      event.aggregateType.slice(0, 40),
      event.aggregateId ?? null,
      event.actorUserId ?? null,
      event.affectedUserId ?? null,
      event.assignedUserId ?? null,
      event.title.slice(0, 180),
      event.body.slice(0, 500),
      event.resourceType?.slice(0, 40) ?? null,
      event.resourceId ?? null,
      event.actionUrl?.slice(0, 300) ?? null,
      JSON.stringify(notificationMetadata(event.metadata)),
      event.deduplicationKey.slice(0, 240)
    ]
  );
}
