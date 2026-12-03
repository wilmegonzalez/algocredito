import { z } from 'zod';
import { amountText, fingerprint } from './account-ledger.rules.js';

/**
 * Débitos automáticos de cuotas desde cuentas, fase 2G (schema 171).
 *
 * El titular autoriza en persona (mandato) que las cuotas de un préstamo suyo se
 * paguen desde una cuenta suya al vencer. El mandato define el alcance (cuotas
 * exigibles, límite por débito, vigencia); el importe real lo decide el motor de
 * préstamos al ejecutar. El cobro es el de 2F con origen AUTO_DEBIT: un solo motor.
 */
export const MANDATE_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REVOKED', 'EXPIRED', 'REJECTED'] as const;
export type MandateStatus = typeof MANDATE_STATUSES[number];
export const EXECUTION_STATUSES = ['SCHEDULED', 'RETRY_PENDING', 'SUCCEEDED', 'NOTHING_DUE', 'FAILED', 'CANCELLED', 'REVERSED'] as const;
export type ExecutionStatus = typeof EXECUTION_STATUSES[number];

/** Cómo consta el consentimiento: formulario firmado digitalizado en el expediente del préstamo o archivado en papel. */
export const CONSENT_METHODS = ['SIGNED_FORM_DIGITIZED', 'SIGNED_FORM_ARCHIVED'] as const;

/** Resultados de un intento. Solo SUCCEEDED produce REC y MOV. */
export const ATTEMPT_OUTCOMES = ['SUCCEEDED', 'NOTHING_DUE', 'INSUFFICIENT_FUNDS', 'LIMIT_EXCEEDED', 'ARREARS_EXCLUDED',
  'MANDATE_INACTIVE', 'MANDATE_EXPIRED', 'ACCOUNT_RESTRICTED', 'LOAN_NOT_PAYABLE', 'LICENSE_UNAVAILABLE',
  'AUTHORIZATION_REQUIRED', 'PRODUCT_DISABLED', 'ACCOUNTING_ERROR', 'TECHNICAL_ERROR'] as const;
export type AttemptOutcome = typeof ATTEMPT_OUTCOMES[number];

/**
 * Qué hace la ejecución después de un intento. Lo transitorio se reintenta dentro
 * del límite; lo que cambió la obligación o el mandato la cierra.
 */
export function nextExecutionStatus(outcome: AttemptOutcome, attempts: number, maxAttempts: number): ExecutionStatus {
  switch (outcome) {
    case 'SUCCEEDED': return 'SUCCEEDED';
    case 'NOTHING_DUE': return 'NOTHING_DUE';
    case 'MANDATE_INACTIVE': case 'MANDATE_EXPIRED': case 'LOAN_NOT_PAYABLE': return 'CANCELLED';
    case 'LIMIT_EXCEEDED': case 'ARREARS_EXCLUDED': case 'PRODUCT_DISABLED': return 'FAILED';
    default: return attempts >= maxAttempts ? 'FAILED' : 'RETRY_PENDING';
  }
}

/** Errores conocidos del cobro o de la base que se traducen a un resultado legible. */
export function outcomeForError(code: string | undefined): AttemptOutcome {
  switch (code) {
    case 'ACCOUNT_INSUFFICIENT_FUNDS': case 'ACCOUNT_INSUFFICIENT_AVAILABLE': return 'INSUFFICIENT_FUNDS';
    case 'ACCOUNT_RESTRICTED': case 'ACCOUNT_NOT_OPERABLE': return 'ACCOUNT_RESTRICTED';
    case 'ACCOUNT_AUTHORIZATION_REQUIRED': return 'AUTHORIZATION_REQUIRED';
    case 'ACCOUNTS_COMMERCIAL_UNAVAILABLE': case 'ACCOUNTS_MODULE_UNAVAILABLE': return 'LICENSE_UNAVAILABLE';
    case 'ACCOUNT_AUTODEBIT_MANDATE_INACTIVE': case 'ACCOUNT_AUTODEBIT_MANDATE_MISMATCH': return 'MANDATE_INACTIVE';
    // K5-B: sin instrumento empresarial vigente o sin política, el cobro se cancela; ningún reintento lo evita.
    case 'BUSINESS_SAVINGS_MANDATE_NOT_AUTHORIZED': case 'BUSINESS_SAVINGS_NOT_ENABLED': case 'BUSINESS_SAVINGS_AUTHORIZATION_REQUIRED':
      return 'MANDATE_INACTIVE';
    case 'ACCOUNT_AUTODEBIT_MANDATE_EXPIRED': return 'MANDATE_EXPIRED';
    case 'ACCOUNT_AUTODEBIT_LIMIT_EXCEEDED': return 'LIMIT_EXCEEDED';
    case 'ACCOUNT_AUTODEBIT_PRODUCT_DISABLED': case 'ACCOUNT_LOAN_PAYMENT_NOT_ENABLED': return 'PRODUCT_DISABLED';
    case 'LOAN_NOT_ACTIVE': case 'LOAN_NOT_FOUND': return 'LOAN_NOT_PAYABLE';
    case 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_NOT_CONFIGURED': case 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_NOT_POSTED':
    case 'ACCOUNTING_PERIOD_CLOSED': case 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_MISMATCH': return 'ACCOUNTING_ERROR';
    default: return 'TECHNICAL_ERROR';
  }
}

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM.');
export const settingsSchema = z.object({
  enabled: z.boolean(),
  windowStart: time,
  windowEnd: time,
  retryIntervalMinutes: z.number().refine(Number.isInteger, 'Expected integer, received float').min(15).max(1440),
  maxAttempts: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10),
  weekendPolicy: z.enum(['SAME_DAY', 'NEXT_BUSINESS_DAY']),
  includeOverdue: z.boolean(),
  maxCatchUpDays: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(30),
  mandateApprovalRequired: z.boolean(),
  /** 172: margen dentro de la ventana tras el cual una ejecución sin procesar levanta una alerta. */
  overdueAlertMinutes: z.number().refine(Number.isInteger, 'Expected integer, received float').min(15).max(1440).default(60),
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(0),
  reason: z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(500)
}).strict().superRefine((data, context) => {
  if (data.windowStart >= data.windowEnd) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['windowEnd'], message: 'La ventana debe terminar después de empezar, el mismo día.' });
  }
});
export type AutoDebitSettingsInput = z.infer<typeof settingsSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa una fecha AAAA-MM-DD.');
export const mandateCreateSchema = z.object({
  loanId: z.string().guid('Invalid uuid'),
  accountId: z.string().guid('Invalid uuid'),
  maxAmount: amountText.nullable().default(null),
  startDate: isoDate,
  endDate: isoDate.nullable().default(null),
  replacesMandateId: z.string().guid('Invalid uuid').nullable().default(null),
  idempotencyKey: z.string().guid('Invalid uuid'),
  /** K5-B: mandato empresarial aprobado (K5-A) cuando la cuenta es de una empresa. */
  businessInstrumentId: z.string().guid('Invalid uuid').nullable().default(null),
  consent: z.object({
    /** Quien atiende confirma que verificó la identidad del titular presente. */
    identityVerified: z.literal(true, { error: 'Confirma que verificaste la identidad del titular.' }),
    /** El titular leyó y entendió el alcance (cuotas, límite y vigencia) antes de firmar. */
    informed: z.literal(true, { error: 'Confirma que el titular conoce el alcance de la autorización.' }),
    method: z.enum(CONSENT_METHODS),
    reference: z.string().trim().min(3, 'Indica la referencia del formulario firmado.').max(120),
    evidenceDocumentId: z.string().guid('Invalid uuid').nullable().default(null),
    archiveLocation: z.string().trim().max(200).nullable().default(null).transform(value => value ? value : null),
    notes: z.string().trim().max(500).nullable().default(null).transform(value => value ? value : null)
  }).strict()
}).strict().superRefine((data, context) => {
  if (data.endDate && data.endDate < data.startDate) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['endDate'], message: 'La vigencia debe terminar después de empezar.' });
  }
  if (data.consent.method === 'SIGNED_FORM_DIGITIZED' && !data.consent.evidenceDocumentId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['consent', 'evidenceDocumentId'],
      message: 'Selecciona el formulario firmado del expediente del préstamo.' });
  }
  if (data.consent.method === 'SIGNED_FORM_ARCHIVED' && (!data.consent.archiveLocation || data.consent.archiveLocation.length < 3)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['consent', 'archiveLocation'],
      message: 'Indica dónde se archiva el formulario firmado.' });
  }
  if (data.consent.method === 'SIGNED_FORM_ARCHIVED' && data.consent.evidenceDocumentId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['consent', 'evidenceDocumentId'],
      message: 'Un formulario archivado en papel no lleva documento digital.' });
  }
});
export type MandateCreate = z.infer<typeof mandateCreateSchema>;

export const mandateDecisionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();
export const mandateReasonSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000)
}).strict();

export const mandateListSchema = z.object({
  status: z.enum(MANDATE_STATUSES).optional(),
  loanId: z.string().guid('Invalid uuid').optional(),
  accountId: z.string().guid('Invalid uuid').optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();
export const executionListSchema = z.object({
  status: z.enum(EXECUTION_STATUSES).optional(),
  view: z.enum(['FAILED', 'OPEN', 'ALL']).default('ALL'),
  mandateId: z.string().guid('Invalid uuid').optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();
export const autoDebitContextSchema = z.object({ loanId: z.string().guid('Invalid uuid') }).strict();

/** Huella del registro: repetirlo es un replay; otro contenido con la misma clave, un conflicto. */
export function mandateFingerprint(actorId: string, data: MandateCreate): string {
  return fingerprint(['ACCOUNT_AUTODEBIT_MANDATE', actorId, data.loanId, data.accountId, data.maxAmount ?? '', data.startDate,
    data.endDate ?? '', data.replacesMandateId ?? '', data.consent.method, data.consent.reference,
    data.consent.evidenceDocumentId ?? '', data.consent.archiveLocation ?? '', data.consent.notes ?? '',
    ...(data.businessInstrumentId ? [`business:${data.businessInstrumentId}`] : [])]);
}

/** Día de la semana (0 domingo … 6 sábado) de una fecha civil AAAA-MM-DD. */
function weekday(date: string) {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}
export function addDays(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Día en que se intenta cobrar una obligación. Con NEXT_BUSINESS_DAY, un
 * vencimiento en sábado o domingo se intenta el lunes. No hay calendario de
 * feriados en el sistema: solo se tratan fines de semana.
 */
export function scheduledFor(dueDate: string, policy: 'SAME_DAY' | 'NEXT_BUSINESS_DAY') {
  if (policy === 'SAME_DAY') return dueDate;
  const day = weekday(dueDate);
  return day === 6 ? addDays(dueDate, 2) : day === 0 ? addDays(dueDate, 1) : dueDate;
}

/** Hora local HH:MM dentro de la ventana [inicio, fin) configurada por la empresa. */
export function insideWindow(localTime: string, windowStart: string, windowEnd: string) {
  const hhmm = localTime.slice(0, 5);
  return hhmm >= windowStart.slice(0, 5) && hhmm < windowEnd.slice(0, 5);
}

/**
 * Versión de schema que crea mandatos, ejecuciones, el canal AUTO_DEBIT y la
 * identidad del ejecutor técnico. Antes de tenerla aplicada el worker no escribe
 * nada: el preflight 171 exige que el ID del ejecutor esté libre.
 */
export const AUTODEBIT_REQUIRED_SCHEMA_VERSION = 171;

/**
 * READY: el ledger de migraciones cubre 171 y su estructura existe.
 * INCOMPATIBLE: ni lo uno ni lo otro (base anterior a 171).
 * UNVERIFIED: la consulta falló o ledger y estructura no coinciden.
 * Solo READY permite escribir; los otros dos detienen la pasada.
 */
export type AutoDebitSchemaState = 'READY' | 'INCOMPATIBLE' | 'UNVERIFIED';

export function classifyAutoDebitSchema(observed: { ledgerCovers: boolean; structurePresent: boolean } | null): AutoDebitSchemaState {
  if (!observed) return 'UNVERIFIED';
  if (observed.ledgerCovers && observed.structurePresent) return 'READY';
  if (!observed.ledgerCovers && !observed.structurePresent) return 'INCOMPATIBLE';
  return 'UNVERIFIED';
}

/** Un aviso por cambio de estado y, si persiste, uno cada seis horas. */
export const AUTODEBIT_SCHEMA_NOTICE_INTERVAL_MS = 6 * 3_600_000;
export interface AutoDebitSchemaNotice { state: Exclude<AutoDebitSchemaState, 'READY'>; at: number }

export function autoDebitSchemaNotice(previous: AutoDebitSchemaNotice | null, state: AutoDebitSchemaState, now: number):
  { log: 'warn' | 'info' | null; next: AutoDebitSchemaNotice | null } {
  if (state === 'READY') return { log: previous ? 'info' : null, next: null };
  if (previous?.state === state && now - previous.at < AUTODEBIT_SCHEMA_NOTICE_INTERVAL_MS) return { log: null, next: previous };
  return { log: 'warn', next: { state, at: now } };
}
