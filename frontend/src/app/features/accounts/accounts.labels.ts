import type { AccountActivityState, AccountRestriction, AccountStatus, ComplianceProfile, DueDiligenceLevel } from './accounts.models';
import { clientDisplayName } from '../../shared/format/client-name';

/** Textos de presentación de Cuentas de Clientes. Los códigos los decide el backend. */
export const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación',
  ACTIVE: 'Activa',
  SUSPENDED: 'Suspendida',
  REJECTED: 'Rechazada',
  CLOSED: 'Cerrada'
};

/** Inactividad: solo marca la cuenta; no la bloquea ni cambia su estado. */
export const ACCOUNT_ACTIVITY_LABELS: Record<AccountActivityState, string> = {
  NOT_APPLICABLE: 'Sin seguimiento',
  ACTIVE: 'Al día',
  APPROACHING: 'Próxima a inactividad',
  DORMANT: 'Inactiva'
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

/** El derecho procede del estado canónico del plan; los avisos regulatorios son independientes. */
export const COMMERCIAL_REASON_LABELS: Record<string, string> = {
  ENTERPRISE_REQUIRED: 'Cuentas de clientes requiere el plan Empresarial: cuentas de ahorro ilimitadas, independientes del límite de clientes o socios. Se conservan la consulta y las operaciones de salida autorizadas.',
  SUBSCRIPTION_INACTIVE: 'La suscripción está en modo de solo consulta. Revisa tu plan para registrar cambios.',
  PROVIDER_CONTRACT_PENDING: 'No pudimos confirmar el acceso de la suscripción a Cuentas de Clientes. Solicita al administrador de la plataforma revisar su sincronización. Puedes consultar la información existente.',
  ENTITLEMENT_UNAVAILABLE: 'No pudimos confirmar el estado de la suscripción. Las aperturas y operaciones de Cuentas de Clientes están bloqueadas hasta confirmarlo.'
};
/** Mensaje breve para formularios de operación, que solo conocen si el módulo está habilitado. */
export const COMMERCIAL_UNAVAILABLE_SHORT = 'Cuentas de Clientes no está habilitado comercialmente para esta empresa.';
export function commercialNotice(reason: string | null): string {
  return (reason && COMMERCIAL_REASON_LABELS[reason]) || COMMERCIAL_UNAVAILABLE_SHORT;
}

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
  return clientDisplayName(account) || 'Sin titular';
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

// --- Transferencias internas (169) ------------------------------------------------
export const TRANSFER_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente de aprobación', APPROVED: 'Aprobada', REJECTED: 'Rechazada', CANCELLED: 'Cancelada',
  EXPIRED: 'Vencida', EXECUTED: 'Ejecutada', REVIEW_REQUIRED: 'Incidencia por regularizar'
};
export function transferStatusTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'EXECUTED') return 'POSITIVE';
  if (status === 'PENDING' || status === 'APPROVED' || status === 'REVIEW_REQUIRED') return 'WARNING';
  if (status === 'REJECTED') return 'NEGATIVE';
  return 'NEUTRAL';
}
export const TRANSFER_REVIEW_REASON_LABELS: Record<string, string> = {
  DESTINATION_FUNDS_INSUFFICIENT: 'La cuenta de destino ya no tiene los fondos recibidos.',
  DESTINATION_NOT_OPERABLE: 'La cuenta de destino no admite débitos en su estado actual.',
  DESTINATION_RESTRICTED: 'La cuenta de destino tiene una restricción de débitos.',
  ORIGIN_NOT_OPERABLE: 'La cuenta de origen está cerrada.'
};
export const TRANSFER_DESTINATION_REASON_LABELS: Record<string, string> = {
  SAME_ACCOUNT: 'Es la misma cuenta de origen.', NOT_ACTIVE: 'La cuenta no está activa.',
  RESTRICTED: 'La cuenta tiene una restricción de créditos.', CURRENCY: 'La moneda es distinta.',
  BRANCH_HOLDER: 'Es de otra sucursal y de otro titular: entre sucursales solo se transfiere entre cuentas del mismo titular.',
  PRODUCT: 'Su producto no admite transferencias.', HOLDER: 'Su titular no está vigente o identificado.'
};

// --- Pagos de préstamos desde cuentas (170) ------------------------------------------
export const LOAN_PAYMENT_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente de aprobación', APPROVED: 'Aprobado', REJECTED: 'Rechazado', CANCELLED: 'Cancelado',
  EXPIRED: 'Vencido', EXECUTED: 'Aplicado', REVERSED: 'Anulado'
};
export function loanPaymentStatusTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'EXECUTED') return 'POSITIVE';
  if (status === 'PENDING' || status === 'APPROVED') return 'WARNING';
  if (status === 'REJECTED' || status === 'REVERSED') return 'NEGATIVE';
  return 'NEUTRAL';
}
export const LOAN_PAYMENT_TYPE_LABELS: Record<string, string> = { INSTALLMENT: 'Pago de cuotas', PRINCIPAL: 'Abono a capital' };
export const LOAN_PAYMENT_AUTHORIZATION_LABELS: Record<string, string> = {
  SIGNED_FORM: 'Formulario firmado por el titular', IN_PERSON_CONFIRMATION: 'Confirmación presencial del titular',
  STANDING_MANDATE: 'Autorización de débito automático'
};
export const LOAN_PAYMENT_ACCOUNT_REASON_LABELS: Record<string, string> = {
  STATUS: 'La cuenta no está activa.', RESTRICTED: 'La cuenta tiene una restricción de débitos.',
  CURRENCY: 'La moneda es distinta a la del préstamo.', PRODUCT: 'Su producto no admite pagos de préstamos.',
  AUTHORIZATION: 'Falta la autorización legal de esta clase de cuenta.',
  ACCOUNTING: 'Contabilidad no tiene configurado el pasivo de depósitos.', NO_FUNDS: 'Sin saldo disponible.'
};

// --- Estados de cuenta (168) -------------------------------------------------------
export const STATEMENT_KIND_LABELS: Record<string, string> = {
  DEPOSIT: 'Depósito', WITHDRAWAL: 'Retiro', DEPOSIT_REVERSAL: 'Reverso de depósito',
  WITHDRAWAL_REVERSAL: 'Reverso de retiro', TRANSFER_OUT: 'Transferencia enviada', TRANSFER_IN: 'Transferencia recibida',
  TRANSFER_OUT_REVERSAL: 'Reverso de transferencia enviada', TRANSFER_IN_REVERSAL: 'Reverso de transferencia recibida',
  LOAN_PAYMENT: 'Pago de préstamo', LOAN_PRINCIPAL_PAYMENT: 'Abono a capital', LOAN_PAYMENT_REVERSAL: 'Reverso de pago de préstamo',
  INTEREST_CREDIT: 'Intereses acreditados', INTEREST_REVERSAL: 'Reverso de intereses',
  COMPENSATION: 'Compensación', OTHER: 'Movimiento'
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

// --- Débitos automáticos (171) -------------------------------------------------------
export const AUTODEBIT_MANDATE_STATUS_LABELS: Record<string, string> = {
  PENDING_APPROVAL: 'Por aprobar', ACTIVE: 'Activo', SUSPENDED: 'Suspendido', REVOKED: 'Revocado', EXPIRED: 'Vencido',
  REJECTED: 'Rechazado'
};
export function autoDebitMandateTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'ACTIVE') return 'POSITIVE';
  if (status === 'PENDING_APPROVAL' || status === 'SUSPENDED') return 'WARNING';
  if (status === 'REJECTED' || status === 'REVOKED') return 'NEGATIVE';
  return 'NEUTRAL';
}
/** Qué pasó con cada cuota: pagada automáticamente, pendiente, sin cobro… */
export const AUTODEBIT_EXECUTION_STATUS_LABELS: Record<string, string> = {
  SCHEDULED: 'Pendiente de débito', RETRY_PENDING: 'Reintento programado', SUCCEEDED: 'Pagada automáticamente',
  NOTHING_DUE: 'Ya estaba pagada (sin débito)', FAILED: 'No debitada', CANCELLED: 'Cancelada', REVERSED: 'Revertida'
};
export function autoDebitExecutionTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'SUCCEEDED') return 'POSITIVE';
  if (status === 'SCHEDULED' || status === 'RETRY_PENDING') return 'WARNING';
  if (status === 'FAILED' || status === 'REVERSED') return 'NEGATIVE';
  return 'NEUTRAL';
}
export const AUTODEBIT_OUTCOME_LABELS: Record<string, string> = {
  SUCCEEDED: 'Cobrada', NOTHING_DUE: 'Nada que cobrar', INSUFFICIENT_FUNDS: 'Fondos insuficientes',
  LIMIT_EXCEEDED: 'Supera el límite autorizado', ARREARS_EXCLUDED: 'Cuota vencida fuera del alcance',
  MANDATE_INACTIVE: 'Autorización no vigente', MANDATE_EXPIRED: 'Autorización vencida',
  ACCOUNT_RESTRICTED: 'Cuenta restringida o inactiva', LOAN_NOT_PAYABLE: 'Préstamo no vigente',
  LICENSE_UNAVAILABLE: 'Módulo de cuentas no disponible', AUTHORIZATION_REQUIRED: 'Falta la autorización regulatoria',
  PRODUCT_DISABLED: 'El producto no admite débitos automáticos', ACCOUNTING_ERROR: 'Contabilidad no disponible',
  TECHNICAL_ERROR: 'Error técnico (se reintenta)'
};
export const AUTODEBIT_CONSENT_LABELS: Record<string, string> = {
  SIGNED_FORM_DIGITIZED: 'Formulario firmado y digitalizado en el expediente',
  SIGNED_FORM_ARCHIVED: 'Formulario firmado archivado en físico'
};
export const AUTODEBIT_WEEKEND_LABELS: Record<string, string> = {
  SAME_DAY: 'Cobrar el mismo día del vencimiento', NEXT_BUSINESS_DAY: 'Si vence en fin de semana, cobrar el lunes'
};

// --- Alertas de débitos automáticos (172) ---------------------------------------------
export const AUTODEBIT_ALERT_KIND_LABELS: Record<string, string> = {
  FAILED_DEFINITIVE: 'Débito fallido', RETRIES_EXHAUSTED: 'Reintentos agotados', TECHNICAL_REPEATED: 'Fallo técnico repetido',
  OVERDUE_UNPROCESSED: 'Sin procesar a tiempo'
};
export const AUTODEBIT_ALERT_CATEGORY_LABELS: Record<string, string> = {
  BUSINESS: 'Del titular o de la cuenta', CONFIGURATION: 'Configuración', TECHNICAL: 'Técnico', PROCESSING: 'Procesamiento'
};
export const AUTODEBIT_ALERT_PRIORITY_LABELS: Record<string, string> = { CRITICAL: 'Crítica', HIGH: 'Alta', MEDIUM: 'Media' };
export const AUTODEBIT_ALERT_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Pendiente', ACKNOWLEDGED: 'En revisión', RESOLVED: 'Cerrada'
};
export const AUTODEBIT_ALERT_RESOLUTION_LABELS: Record<string, string> = {
  ATTENDED: 'Atendida', AUTO_CLEARED: 'Se resolvió sola', SUPERSEDED: 'Pasó a una alerta definitiva'
};
export const AUTODEBIT_ALERT_EVENT_LABELS: Record<string, string> = {
  RAISED: 'Alerta creada', ACKNOWLEDGED: 'Reconocida', RESOLVED: 'Atendida', AUTO_CLEARED: 'Se resolvió sola',
  SUPERSEDED: 'Pasó a una alerta definitiva', REOPENED: 'Reabierta: volvió a ocurrir'
};
export function autoDebitAlertPriorityTone(priority: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (priority === 'CRITICAL') return 'NEGATIVE';
  if (priority === 'HIGH') return 'WARNING';
  return 'NEUTRAL';
}
export function autoDebitAlertStatusTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'OPEN') return 'WARNING';
  if (status === 'RESOLVED') return 'POSITIVE';
  return 'NEUTRAL';
}

// --- Intereses de ahorro (173) ----------------------------------------------------------
export const INTEREST_DAY_COUNT_LABELS: Record<string, string> = {
  ACT_365F: 'Días reales sobre 365', ACT_360: 'Días reales sobre 360'
};
export const INTEREST_BALANCE_BASIS_LABELS: Record<string, string> = {
  LEDGER: 'Saldo contable al cierre del día', LEDGER_LESS_HOLDS: 'Saldo contable menos retenciones administrativas'
};
export const INTEREST_FREQUENCY_LABELS: Record<string, string> = { MONTHLY: 'Mensual', QUARTERLY: 'Trimestral' };
export const INTEREST_SUSPENDED_LABELS: Record<string, string> = {
  ACCRUE: 'Sigue generando intereses (se acreditan al reactivarse)', PAUSE: 'No genera intereses mientras está suspendida'
};
export const INTEREST_TERMS_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Por aprobar', APPROVED: 'Aprobadas', REJECTED: 'Rechazadas', CANCELLED: 'Canceladas'
};
export const INTEREST_POSTING_STATUS_LABELS: Record<string, string> = {
  PROCESSING: 'En proceso', CREDITED: 'Acreditados', NO_INTEREST: 'Sin intereses', REVERSED: 'Revertidos'
};
export const INTEREST_REVERSAL_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Reverso por aprobar', PROCESSING: 'Reverso en proceso', EXECUTED: 'Revertido', REJECTED: 'Reverso rechazado',
  CANCELLED: 'Reverso cancelado', REVIEW_REQUIRED: 'Reverso en revisión: sin fondos'
};
export const INTEREST_KIND_LABELS: Record<string, string> = { REGULAR: 'Periódica', EARLY: 'Liquidación anticipada' };
/** Tipos del subledger que el reporte de movimientos deja filtrar (los habilitados por migración). */
export const MOVEMENT_TYPE_FILTER_LABELS: Record<string, string> = {
  CASH_DEPOSIT: 'Depósitos', CASH_WITHDRAWAL: 'Retiros', TRANSFER_IN: 'Transferencias recibidas', TRANSFER_OUT: 'Transferencias enviadas',
  LOAN_PAYMENT: 'Pagos de préstamos', LOAN_PRINCIPAL_PAYMENT: 'Abonos a capital', INTEREST_CREDIT: 'Intereses', FEE_DEBIT: 'Comisiones',
  BANK_TRANSFER_IN: 'Transferencias bancarias', CHECK_DEPOSIT: 'Depósitos de cheques'
};
export const MOVEMENT_STATE_LABELS: Record<string, string> = { ORIGINAL: 'Original', REVERSED: 'Revertido', CORRECTION: 'Corrección' };
/** Comisión de mantenimiento (188). */
export const FEE_TERMS_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Por aprobar', APPROVED: 'Aprobada', REJECTED: 'Rechazada', CANCELLED: 'Cancelada'
};
export const FEE_CHARGE_STATUS_LABELS: Record<string, string> = {
  PROCESSING: 'En proceso', CHARGED: 'Cobrada', WAIVED: 'Exenta por saldo', NOT_CHARGED_FUNDS: 'No cobrada: sin fondos',
  NOT_CHARGED_STATUS: 'No cobrada: cuenta no activa', REVERSED: 'Devuelta'
};
export const FEE_REFUND_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Devolución por aprobar', PROCESSING: 'Devolución en proceso', EXECUTED: 'Devuelta', REJECTED: 'Devolución rechazada',
  CANCELLED: 'Devolución cancelada'
};
/** Depósitos por transferencia bancaria y cheque (189). */
export const BANK_DEPOSIT_CHANNEL_LABELS: Record<string, string> = { TRANSFER: 'Transferencia bancaria', CHECK: 'Cheque' };
export const BANK_DEPOSIT_STATUS_LABELS: Record<string, string> = {
  RECEIVED: 'En tránsito: por confirmar', PROCESSING: 'En proceso', CREDITED: 'Acreditado', REJECTED: 'Rechazado',
  RETURNED: 'Cheque devuelto', EXPIRED: 'Vencido sin confirmar', REVERSED: 'Revertido'
};
export const BANK_REVERSAL_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Reverso por aprobar', PROCESSING: 'Reverso en proceso', EXECUTED: 'Revertido', REJECTED: 'Reverso rechazado',
  CANCELLED: 'Reverso cancelado', EXPIRED: 'Reverso vencido', REVIEW_REQUIRED: 'Reverso en revisión: sin fondos'
};
export function bankDepositTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'CREDITED') return 'POSITIVE';
  if (status === 'RECEIVED' || status === 'PROCESSING') return 'WARNING';
  if (status === 'REVERSED' || status === 'RETURNED') return 'NEGATIVE';
  return 'NEUTRAL';
}
export function feeChargeTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'CHARGED') return 'POSITIVE';
  if (status === 'REVERSED') return 'NEGATIVE';
  if (status === 'NOT_CHARGED_FUNDS' || status === 'PROCESSING') return 'WARNING';
  return 'NEUTRAL';
}
export function interestPostingTone(status: string): 'POSITIVE' | 'WARNING' | 'NEGATIVE' | 'NEUTRAL' {
  if (status === 'CREDITED') return 'POSITIVE';
  if (status === 'REVERSED') return 'NEGATIVE';
  if (status === 'PROCESSING') return 'WARNING';
  return 'NEUTRAL';
}
/** Tasa nominal anual en texto (sin ceros sobrantes): «4.25 %». */
export function formatRateText(value: string | null | undefined): string {
  if (!value) return '—';
  const [whole, fraction = ''] = value.split('.');
  const trimmed = fraction.replace(/0+$/, '');
  return `${whole}${trimmed ? '.' + trimmed : ''} %`;
}
