const dateTime = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('es-DO', { dateStyle: 'medium' });

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateTime.format(date);
}
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateOnly.format(date);
}
export function idempotencyKey(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}
export const REQUEST_LABELS: Record<string, string> = {
  USER_MFA_RESET: 'Restablecimiento del autenticador', USER_ACCESS_UNLOCK: 'Desbloqueo de acceso', TENANT_SUSPEND: 'Suspensión de empresa',
  TENANT_REACTIVATE: 'Reactivación de empresa', TRIAL_EXTEND: 'Extensión de prueba', TRIAL_GRANT_14_DAYS: 'Nueva prueba de 14 días',
  SAVINGS_ELIGIBILITY_GRANT: 'Concesión de elegibilidad de ahorro', SAVINGS_ELIGIBILITY_SUSPEND: 'Suspensión de elegibilidad de ahorro', SAVINGS_ELIGIBILITY_REVOKE: 'Revocación de elegibilidad de ahorro'
};
export const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente', IN_REVIEW: 'En revisión', NEEDS_INFO: 'Requiere información', APPROVED: 'Aprobada', REJECTED: 'Rechazada',
  EXECUTED: 'Ejecutada', CANCELED: 'Cancelada', ACTIVE: 'Activa', SUSPENDED: 'Suspendida', EXPIRED: 'Vencida', INACTIVE: 'Inactiva',
  PENDING_REVIEW: 'En revisión', REVOKED: 'Revocada', TRIALING: 'En prueba', PAST_DUE: 'Pago pendiente', CANCELED_SUB: 'Cancelada',
  PENDING_ACTIVATION: 'Pendiente de activación', DISABLED: 'Desactivada', NONE: 'Sin suscripción'
};
export function statusTone(status: string): string {
  if (['ACTIVE', 'APPROVED', 'EXECUTED', 'SUCCESS', 'TRIALING'].includes(status)) return 'badge-success';
  if (['REJECTED', 'SUSPENDED', 'DENIED', 'FAILURE', 'REVOKED', 'DISABLED', 'EXPIRED'].includes(status)) return 'badge-danger';
  if (['PENDING', 'NEEDS_INFO', 'PENDING_REVIEW', 'PAST_DUE', 'PENDING_ACTIVATION'].includes(status)) return 'badge-warning';
  return 'badge-info';
}
