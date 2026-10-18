import type { AccountRestriction, AccountStatus, ComplianceProfile, DueDiligenceLevel } from './accounts.models';

/** Textos de presentación de Cuentas de Clientes. Los códigos los decide el backend. */
export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación',
  ACTIVE: 'Activa',
  SUSPENDED: 'Suspendida',
  REJECTED: 'Rechazada',
  CLOSED: 'Cerrada'
};

export const ACCOUNT_RESTRICTION_LABELS: Record<AccountRestriction, string> = {
  NONE: 'Sin restricción',
  NO_DEBITS: 'Sin débitos',
  NO_CREDITS: 'Sin créditos',
  TOTAL: 'Bloqueo total'
};

export const ACCOUNT_EVENT_LABELS: Record<string, string> = {
  REQUESTED: 'Apertura solicitada',
  APPROVED: 'Apertura aprobada y cuenta activada',
  REJECTED: 'Apertura rechazada',
  SUSPENDED: 'Cuenta suspendida',
  REACTIVATED: 'Cuenta reactivada',
  RESTRICTED: 'Restricción modificada',
  CLOSED: 'Cuenta cerrada'
};

export const DILIGENCE_LABELS: Record<DueDiligenceLevel, string> = {
  SIMPLIFIED: 'Simplificada',
  STANDARD: 'Estándar',
  ENHANCED: 'Reforzada'
};

export const COMPLIANCE_STATE_LABELS: Record<ComplianceProfile['state'], string> = {
  MISSING: 'Sin perfil',
  PENDING_REVIEW: 'Pendiente de revisión',
  RETURNED: 'Devuelto para corrección',
  EXPIRED: 'Vencido',
  CURRENT: 'Vigente'
};

export const PEP_LABELS: Record<string, string> = {
  NOT_PEP: 'No es persona expuesta',
  PEP: 'Persona expuesta políticamente',
  PEP_RELATED: 'Relacionada con persona expuesta',
  UNKNOWN: 'Sin determinar'
};

export const FUNDS_LABELS: Record<string, string> = {
  SALARY: 'Salario',
  BUSINESS: 'Negocio propio',
  REMITTANCES: 'Remesas',
  PENSION: 'Pensión',
  SAVINGS: 'Ahorros',
  OTHER: 'Otro'
};

export const BAND_LABELS: Record<string, string> = {
  UP_TO_25K: 'Hasta 25,000',
  UP_TO_100K: 'Hasta 100,000',
  UP_TO_500K: 'Hasta 500,000',
  OVER_500K: 'Más de 500,000'
};

export const RISK_LABELS: Record<string, string> = { LOW: 'Bajo', MEDIUM: 'Medio', HIGH: 'Alto' };

export const COMMERCIAL_REASON_LABELS: Record<string, string> = {
  PROVIDER_CONTRACT_PENDING: 'El plan contratado todavía no incluye Cuentas de Clientes. El módulo comercial está pendiente del contrato del proveedor de suscripciones.',
  ENTITLEMENT_UNAVAILABLE: 'No fue posible confirmar los derechos de la suscripción de la empresa.'
};

export const AUTHORIZATION_ACTION_LABELS: Record<string, string> = {
  GRANTED: 'Otorgada',
  SUSPENDED: 'Suspendida',
  REINSTATED: 'Restablecida',
  REVOKED: 'Revocada'
};

/** Tono visual del estado (mismo sistema que el resto de la aplicación). */
export function accountStatusTone(status: AccountStatus): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'ACTIVE') return 'POSITIVE';
  if (status === 'PENDING_APPROVAL' || status === 'SUSPENDED') return 'WARNING';
  if (status === 'REJECTED') return 'NEGATIVE';
  return 'NEUTRAL';
}

export function holderName(account: { holderFirstName: string | null; holderLastName: string | null }): string {
  return [account.holderFirstName, account.holderLastName].filter(Boolean).join(' ') || 'Sin titular';
}

/** Clave idempotente estable por intento de apertura. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

export const RELATIONSHIP_LABELS: Record<string, string> = {
  SELF: 'Soy este cliente',
  SPOUSE_PARTNER: 'Cónyuge o pareja',
  PARENT: 'Madre o padre',
  CHILD: 'Hija o hijo',
  SIBLING: 'Hermana o hermano',
  OTHER_FAMILY: 'Otro familiar',
  BUSINESS_PARTNER: 'Socio de negocio',
  OTHER: 'Otra relación'
};

export const LINK_BASIS_LABELS: Record<string, string> = {
  DOCUMENT_MATCH: 'Coincidencia documental',
  DECLARED: 'Declarada por el usuario',
  ADMIN: 'Registrada por administración'
};

export const LINK_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente de resolver',
  CONFIRMED: 'Confirmada',
  DISMISSED: 'Descartada',
  ENDED: 'Terminada'
};
