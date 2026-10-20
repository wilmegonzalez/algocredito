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

/** 162: texto decimal exacto con separador de miles, sin pasar por Number. */
export function formatMoneyText(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const negative = value.startsWith('-');
  const [whole = '0', fraction = '00'] = (negative ? value.slice(1) : value).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

export const HOLD_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Activa', RELEASED: 'Liberada', CONSUMED: 'Consumida', EXPIRED: 'Vencida'
};
export const HOLD_KIND_LABELS: Record<string, string> = {
  ADMINISTRATIVE: 'Retención administrativa', OPERATIONAL: 'Reserva operativa'
};
export const AMOUNT_TEXT_PATTERN = /^\d{1,16}(\.\d{1,2})?$/;

/** Centavos exactos de un importe en texto (BigInt, nunca Number). Inválido → null. */
export function moneyCents(value: string | null | undefined): bigint | null {
  const text = (value ?? '').trim();
  if (!/^-?\d{1,16}(\.\d{1,2})?$/.test(text)) return null;
  const negative = text.startsWith('-');
  const [whole = '0', fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return negative ? -cents : cents;
}
/** Texto exacto con dos decimales desde centavos. */
export function centsText(cents: bigint): string {
  const negative = cents < 0n, abs = negative ? -cents : cents;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** 164: estados de un retiro en efectivo. */
export const WITHDRAWAL_STATUS_LABELS: Record<string, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación', APPROVED: 'Aprobado, por entregar', REJECTED: 'Rechazado',
  EXPIRED: 'Vencido', CANCELLED: 'Cancelado', EXECUTED: 'Entregado'
};
export function withdrawalStatusTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'EXECUTED') return 'POSITIVE';
  if (status === 'PENDING_APPROVAL' || status === 'APPROVED') return 'WARNING';
  if (status === 'REJECTED') return 'NEGATIVE';
  return 'NEUTRAL';
}

// --- Estados de cuenta (168) -------------------------------------------------------
export const STATEMENT_KIND_LABELS: Record<string, string> = {
  DEPOSIT: 'Depósito', WITHDRAWAL: 'Retiro', DEPOSIT_REVERSAL: 'Reverso de depósito',
  WITHDRAWAL_REVERSAL: 'Reverso de retiro', COMPENSATION: 'Compensación', OTHER: 'Movimiento'
};
export const STATEMENT_NATURE_LABELS: Record<string, string> = {
  ORIGINAL: 'Originales', COMPENSATION: 'Compensaciones', REVERSED: 'Reversados'
};
/** 2026-10-20 → 20/10/2026, sin pasar por Date (evita desfases de zona horaria). */
export function formatCalendarDate(value: string | null | undefined): string {
  if (!value) return '—';
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}
