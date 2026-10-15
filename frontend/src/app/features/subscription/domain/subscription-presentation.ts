import type {
  AlgoBackBillingOverview, AlgoBackProvisioningStatus, AlgoBackSubscriptionState,
  SubscriptionStatus
} from '../models/subscription.models';

const PROVISIONING_LABELS: Record<AlgoBackProvisioningStatus, string> = {
  PENDING: 'Preparando la vinculación con AlgoBack',
  WAITING_FISCAL_ID: 'Vinculación de facturación pendiente',
  TENANT_CREATING: 'Vinculando la cuenta con AlgoBack',
  TENANT_CREATED: 'Cuenta vinculada; todavía no hay una suscripción contratada',
  SUBSCRIPTION_CREATING: 'Creando la suscripción',
  PAYMENT_SETUP_PENDING: 'Falta confirmar el método de pago de la suscripción',
  READY: 'Configuración de facturación lista',
  FAILED_RETRYABLE: 'La configuración de facturación está pendiente',
  FAILED_TERMINAL: 'No se pudo completar la configuración de facturación',
  RECONCILIATION_REQUIRED: 'La información de facturación requiere revisión',
  LINKED: 'Cuenta vinculada con AlgoBack',
  IN_PROGRESS: 'Configuración de facturación en curso'
};

const SUBSCRIPTION_STATE_LABELS: Record<AlgoBackSubscriptionState, string> = {
  pendiente_pago: 'Pago pendiente',
  activa: 'Activa',
  suspendida: 'Suspendida',
  cancelada: 'Cancelada',
  cancelada_pendiente: 'Cancelación programada',
  expirada: 'Expirada',
  vencida: 'Pago vencido'
};

const LOCAL_SUBSCRIPTION_STATUS_LABELS: Record<SubscriptionStatus, string> = {
  TRIALING: 'Prueba activa',
  ACTIVE: 'Activa',
  GRACE_PERIOD: 'Período de gracia',
  PAST_DUE: 'Pago vencido',
  SUSPENDED: 'Suspendida',
  CANCELED: 'Cancelada',
  CANCELLED: 'Cancelada',
  EXPIRED: 'Expirada'
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  completado: 'Completado',
  anulado: 'Anulado',
  fallido: 'Fallido',
  pendiente: 'Pendiente'
};

const PLAN_LABELS: Record<string, string> = {
  esencial: 'Esencial',
  profesional: 'Profesional',
  avanzado: 'Avanzado',
  empresarial: 'Empresarial'
};

export function provisioningStatusLabel(status: string | null | undefined): string {
  return status && status in PROVISIONING_LABELS
    ? PROVISIONING_LABELS[status as AlgoBackProvisioningStatus]
    : 'Estado de facturación pendiente de confirmar';
}

export function algoBackSubscriptionStateLabel(
  state: string | null | undefined
): string {
  return state && state in SUBSCRIPTION_STATE_LABELS
    ? SUBSCRIPTION_STATE_LABELS[state as AlgoBackSubscriptionState]
    : 'Estado de suscripción pendiente de confirmar';
}

export function billingOverviewStateLabel(billing: AlgoBackBillingOverview): string {
  if (billing.subscriptionLinked && billing.state) {
    return algoBackSubscriptionStateLabel(billing.state);
  }
  return provisioningStatusLabel(billing.provisioningStatus);
}

export function subscriptionStatusLabel(
  status: SubscriptionStatus,
  externalState?: AlgoBackSubscriptionState | null
): string {
  if(externalState==='cancelada')return 'Cancelada';
  if (externalState === 'cancelada_pendiente') return 'Cancelación programada';
  return LOCAL_SUBSCRIPTION_STATUS_LABELS[status]
    ?? 'Estado de suscripción pendiente de confirmar';
}

export function paymentStatusLabel(status: string | null | undefined): string {
  return status ? PAYMENT_STATUS_LABELS[status] ?? 'En revisión' : 'Sin estado';
}

export function paymentPlanLabel(plan: string | null | undefined): string {
  return plan ? PLAN_LABELS[plan] ?? 'Plan pendiente de confirmar' : 'Plan pendiente';
}

export function paymentCycleLabel(cycle: string | null | undefined): string {
  if (cycle === 'mensual') return 'Mensual';
  if (cycle === 'anual') return 'Anual';
  return 'Ciclo pendiente';
}

export function paymentMethodSummary(method: string | null | undefined): string {
  if (!method) return 'No informado';
  const value = method.trim().toLowerCase();
  if (['tarjeta', 'card', 'credit_card', 'debit_card', 'azul'].includes(value)) return 'Tarjeta';
  // Only identify a historical card from the payment itself, never the current default.
  const card = /^(visa|mastercard|amex|american express)\s*(?:[*•·]{4}\s*(\d{4}))?$/i.exec(value);
  if (card) {
    const brands: Record<string, string> = {visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', 'american express': 'American Express'};
    return brands[card[1]!] + (card[2] ? ` •••• ${card[2]}` : '');
  }
  return 'No informado';
}

export function paymentProcessorLabel(method: string | null | undefined): string | null {
  return method?.trim().toLowerCase() === 'azul' ? 'AZUL' : null;
}

export type PaymentStatusTone = 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL';

/** Color de presentación del estado de un pago; no decide acceso ni cobros. */
export function paymentStatusTone(status: string | null | undefined): PaymentStatusTone {
  if (status === 'completado') return 'POSITIVE';
  if (status === 'pendiente') return 'WARNING';
  if (status === 'fallido') return 'NEGATIVE';
  return 'NEUTRAL';
}

/**
 * Fecha legible de un pago del historial, sin alterar el dato recibido.
 *
 * Una fecha sin hora se arma con sus partes para no correrse un día por el
 * huso del navegador. Un instante se presenta en la hora de República
 * Dominicana, la del proveedor que registra el cobro. Si el valor no se puede
 * interpretar se devuelve tal cual: nunca se inventa una fecha.
 */
export function billingPaymentDateLabel(value: string | null | undefined): string {
  if (!value) return 'Fecha no informada';
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (dateOnly) {
    const date = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]));
    return date.toLocaleDateString('es-DO', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value;
  return instant.toLocaleString('es-DO', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Santo_Domingo'
  });
}
