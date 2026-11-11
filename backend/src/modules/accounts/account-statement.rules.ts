import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MOVEMENT_DIRECTIONS } from './account-ledger.rules.js';

/**
 * Estados de cuenta (fase 2D, schema 168).
 *
 * Un estado de cuenta es una lectura del subledger (162) por fecha operativa:
 * saldo inicial = saldo contable al cierre del día anterior al período, saldo
 * final = saldo contable al cierre de su último día. Ningún importe pasa por
 * Number: la base calcula y aquí solo se presentan textos decimales.
 */
export const STATEMENT_TEMPLATE_VERSION = 'ACCOUNT_STATEMENT_V1';
/** Un año calendario completo cabe siempre (incluido uno bisiesto). */
export const MAX_STATEMENT_PERIOD_DAYS = 366;
/** Tope de filas de un documento formal: el PDF y su snapshot quedan acotados. */
export const MAX_STATEMENT_MOVEMENTS = 2000;

export const STATEMENT_NATURES = ['ORIGINAL', 'COMPENSATION', 'REVERSED'] as const;
export type StatementNature = typeof STATEMENT_NATURES[number];

const isoDate = z.string().date();

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

const period = { from: isoDate, to: isoDate };
function checkPeriod(data: { from: string; to: string }, context: z.RefinementCtx) {
  if (data.from > data.to) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'El final del período es anterior a su inicio.' });
  } else if (daysBetween(data.from, data.to) + 1 > MAX_STATEMENT_PERIOD_DAYS) {
    context.addIssue({ code: 'custom', path: ['to'], message: `El período no puede superar ${MAX_STATEMENT_PERIOD_DAYS} días.` });
  }
}

/**
 * Consulta en pantalla: sin período, el servidor propone el mes en curso con la
 * fecha de la empresa. Los filtros solo afectan el detalle, nunca el resumen.
 */
export const statementQuerySchema = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  type: z.string().regex(/^[A-Z][A-Z0-9_]{2,31}$/).optional(),
  direction: z.enum(MOVEMENT_DIRECTIONS).optional(),
  nature: z.enum(STATEMENT_NATURES).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25)
}).strict().superRefine((data, context) => { if (data.from && data.to) checkPeriod({ from: data.from, to: data.to }, context); });

/** Emisión formal: siempre el período completo, sin filtros. */
export const statementIssueSchema = z.object({ ...period, idempotencyKey: z.string().guid('Invalid uuid') }).strict().superRefine(checkPeriod);

export const statementListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(50).default(10)
}).strict();

export type MovementKind = 'DEPOSIT' | 'WITHDRAWAL' | 'DEPOSIT_REVERSAL' | 'WITHDRAWAL_REVERSAL'
  | 'TRANSFER_OUT' | 'TRANSFER_IN' | 'TRANSFER_OUT_REVERSAL' | 'TRANSFER_IN_REVERSAL'
  | 'LOAN_PAYMENT' | 'LOAN_PRINCIPAL_PAYMENT' | 'LOAN_PAYMENT_REVERSAL' | 'INTEREST_CREDIT' | 'INTEREST_REVERSAL'
  | 'FEE_CHARGE' | 'FEE_REFUND' | 'BANK_TRANSFER_IN' | 'CHECK_DEPOSIT' | 'BANK_DEPOSIT_REVERSAL' | 'COMPENSATION' | 'OTHER';

export const MOVEMENT_KIND_LABELS: Record<MovementKind, string> = {
  DEPOSIT: 'Depósito en efectivo',
  WITHDRAWAL: 'Retiro en efectivo',
  DEPOSIT_REVERSAL: 'Reverso de depósito',
  WITHDRAWAL_REVERSAL: 'Reverso de retiro',
  TRANSFER_OUT: 'Transferencia enviada',
  TRANSFER_IN: 'Transferencia recibida',
  TRANSFER_OUT_REVERSAL: 'Reverso de transferencia enviada',
  TRANSFER_IN_REVERSAL: 'Reverso de transferencia recibida',
  LOAN_PAYMENT: 'Pago de préstamo',
  LOAN_PRINCIPAL_PAYMENT: 'Abono a capital',
  LOAN_PAYMENT_REVERSAL: 'Reverso de pago de préstamo',
  INTEREST_CREDIT: 'Intereses acreditados',
  INTEREST_REVERSAL: 'Reverso de intereses',
  FEE_CHARGE: 'Comisión de mantenimiento',
  FEE_REFUND: 'Devolución de comisión',
  BANK_TRANSFER_IN: 'Transferencia bancaria recibida',
  CHECK_DEPOSIT: 'Depósito de cheque',
  BANK_DEPOSIT_REVERSAL: 'Reverso de depósito bancario',
  COMPENSATION: 'Compensación',
  OTHER: 'Movimiento'
};

/**
 * Clasifica un movimiento del subledger. Un reverso (163/165/169) es un movimiento
 * propio del mismo tipo, en sentido opuesto y con `reversal_of`: el original
 * conserva su efecto y no se elimina ni se cuenta dos veces.
 */
export function movementKind(type: string, direction: string, reversalOf: string | null): MovementKind {
  if (type === 'CASH_DEPOSIT') return reversalOf ? (direction === 'DEBIT' ? 'DEPOSIT_REVERSAL' : 'COMPENSATION') : 'DEPOSIT';
  if (type === 'CASH_WITHDRAWAL') return reversalOf ? (direction === 'CREDIT' ? 'WITHDRAWAL_REVERSAL' : 'COMPENSATION') : 'WITHDRAWAL';
  if (type === 'TRANSFER_OUT') return reversalOf ? (direction === 'CREDIT' ? 'TRANSFER_OUT_REVERSAL' : 'COMPENSATION') : 'TRANSFER_OUT';
  if (type === 'TRANSFER_IN') return reversalOf ? (direction === 'DEBIT' ? 'TRANSFER_IN_REVERSAL' : 'COMPENSATION') : 'TRANSFER_IN';
  // 170: pago de cuotas o abono a capital desde la cuenta; su anulación devuelve el débito.
  if (type === 'LOAN_PAYMENT' || type === 'LOAN_PRINCIPAL_PAYMENT') {
    return reversalOf ? (direction === 'CREDIT' ? 'LOAN_PAYMENT_REVERSAL' : 'COMPENSATION') : type;
  }
  // 173: acreditación de intereses de ahorro; su reverso aprobado la debita.
  if (type === 'INTEREST_CREDIT') return reversalOf ? (direction === 'DEBIT' ? 'INTEREST_REVERSAL' : 'COMPENSATION') : 'INTEREST_CREDIT';
  // 188: comisión de mantenimiento cobrada; su devolución aprobada la acredita.
  if (type === 'FEE_DEBIT') return reversalOf ? (direction === 'CREDIT' ? 'FEE_REFUND' : 'COMPENSATION') : 'FEE_CHARGE';
  // 189: depósito por transferencia bancaria o cheque confirmado; su reverso aprobado lo debita.
  if (type === 'BANK_TRANSFER_IN' || type === 'CHECK_DEPOSIT') {
    return reversalOf ? (direction === 'DEBIT' ? 'BANK_DEPOSIT_REVERSAL' : 'COMPENSATION') : type;
  }
  return reversalOf ? 'COMPENSATION' : 'OTHER';
}

export function movementConcept(kind: MovementKind, typeLabel: string, documentReferences?: unknown): string {
  // 171: un pago de cuota cobrado por mandato se nombra como tal; los demás conservan su concepto.
  if (kind === 'LOAN_PAYMENT' && autoDebitReference(documentReferences)) return 'Débito automático de cuota';
  if (kind === 'COMPENSATION') return `Compensación: ${typeLabel}`;
  if (kind === 'OTHER') return typeLabel;
  return MOVEMENT_KIND_LABELS[kind];
}

export interface DocumentReference { kind: string; reference: string }

/**
 * MOV (comprobante de cuenta), CJ/EG (operación de caja), en una transferencia
 * (169) la cuenta contraparte enmascarada, en un pago de préstamo (170) su
 * recibo REC y el número del préstamo y, en intereses (173), el período
 * acreditado (`AAAA-MM-DD/AAAA-MM-DD`), desde las referencias del movimiento.
 */
export function referencesOf(value: unknown): { voucher: string | null; cashOperation: string | null; counterpart: string | null;
  loanReceipt: string | null; loanNumber: string | null; interestPeriod: string | null } {
  const list = Array.isArray(value) ? value as DocumentReference[] : [];
  const find = (kind: string) => list.find(item => item?.kind === kind)?.reference ?? null;
  return { voucher: find('ACCOUNT_VOUCHER'), cashOperation: find('CASH_OPERATION'), counterpart: find('TRANSFER_COUNTERPART'),
    loanReceipt: find('LOAN_RECEIPT'), loanNumber: find('LOAN_NUMBER'), interestPeriod: find('INTEREST_PERIOD') };
}

/** 171: el débito de un pago de préstamo lo originó un mandato de débito automático (referencia del mandato). */
export function autoDebitReference(value: unknown): string | null {
  const list = Array.isArray(value) ? value as DocumentReference[] : [];
  return list.find(item => item?.kind === 'AUTODEBIT_MANDATE')?.reference ?? null;
}

/** Últimos cuatro caracteres del documento: identifica sin exponerlo. */
export function maskIdentification(value: string | null | undefined): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return raw.length <= 4 ? '••••' : `${'•'.repeat(Math.min(raw.length - 4, 7))}${raw.slice(-4)}`;
}

/** JSON con claves ordenadas: la misma huella aunque jsonb reordene las claves. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
}

export function sha256Hex(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

export function issueFingerprint(parts: { accountId: string; from: string; to: string; actorId: string; via: string }): string {
  return sha256Hex(canonicalJson(parts));
}

/** Suma exacta de importes con dos decimales (texto → BigInt de centavos → texto). */
export function addMoney(...values: string[]): string {
  const cents = values.reduce((sum, value) => {
    const negative = value.startsWith('-');
    const [whole = '0', fraction = '00'] = (negative ? value.slice(1) : value).split('.');
    const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
    return sum + (negative ? -amount : amount);
  }, 0n);
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  return `${negative ? '-' : ''}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, '0')}`;
}

export function negateMoney(value: string): string {
  return value.startsWith('-') ? value.slice(1) : value === '0.00' ? value : `-${value}`;
}

/** 1234567.5 → «1,234,567.50». Solo presentación del texto recibido. */
export function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const negative = value.startsWith('-');
  const [whole = '0', fraction = '00'] = (negative ? value.slice(1) : value).split('.');
  return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

/** 2026-10-20 → 20/10/2026. */
export function formatDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split('-');
  return `${day}/${month}/${year}`;
}

export const DOCUMENT_TYPE_TEXT: Record<string, string> = { CEDULA: 'Cédula', PASSPORT: 'Pasaporte', RNC: 'RNC' };

export const ACCOUNT_STATUS_TEXT: Record<string, string> = {
  PENDING_APPROVAL: 'Pendiente de aprobación', ACTIVE: 'Activa', SUSPENDED: 'Suspendida', CLOSED: 'Cerrada', REJECTED: 'Rechazada'
};
