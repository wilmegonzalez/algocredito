import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Intereses de ahorro (fase 3A, schema 173).
 *
 * El cálculo vive en la base (`customer_account_interest_daily_173` y
 * `customer_account_interest_gross_173`) y la guarda de cada devengo lo
 * recalcula: este módulo solo valida comandos, planifica fechas (texto
 * `AAAA-MM-DD`, sin zona) y traslada importes como texto decimal exacto.
 * Ningún importe pasa por `Number`.
 */
export const INTEREST_REQUIRED_SCHEMA_VERSION = 173;

export const DAY_COUNTS = ['ACT_365F', 'ACT_360'] as const;
export const BALANCE_BASES = ['LEDGER', 'LEDGER_LESS_HOLDS'] as const;
export const POSTING_FREQUENCIES = ['MONTHLY', 'QUARTERLY'] as const;
export const SUSPENDED_POLICIES = ['ACCRUE', 'PAUSE'] as const;
export const TAX_TREATMENTS = ['NO_WITHHOLDING_DECLARED'] as const;
export type PostingFrequency = typeof POSTING_FREQUENCIES[number];

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const reason = z.string().trim().min(3).max(1000);
const money = z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Importe inválido');
/** Tasa nominal anual en porcentaje: 0 ≤ tasa < 100, hasta seis decimales. Nunca negativa. */
const rate = z.string().trim().regex(/^\d{1,2}(\.\d{1,6})?$/, 'Tasa inválida');

export const termsRequestSchema = z.object({
  remunerated: z.boolean(),
  annualRate: rate.default('0'),
  dayCount: z.enum(DAY_COUNTS).default('ACT_365F'),
  balanceBasis: z.enum(BALANCE_BASES).default('LEDGER'),
  minBalance: money.default('0'),
  postingFrequency: z.enum(POSTING_FREQUENCIES).default('MONTHLY'),
  suspendedPolicy: z.enum(SUSPENDED_POLICIES).default('ACCRUE'),
  taxTreatment: z.enum(TAX_TREATMENTS).nullable().default(null),
  taxBasis: z.string().trim().max(500).nullable().default(null),
  effectiveFrom: z.string().regex(DATE),
  reason,
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict().superRefine((value, ctx) => {
  if (!value.remunerated && !/^0+(\.0+)?$/.test(value.annualRate)) {
    ctx.addIssue({ code: 'custom', path: ['annualRate'], message: 'Sin remuneración la tasa es 0.' });
  }
  if (value.remunerated && (!value.taxTreatment || (value.taxBasis ?? '').length < 3)) {
    ctx.addIssue({ code: 'custom', path: ['taxBasis'],
      message: 'Remunerar exige declarar el tratamiento fiscal y su base documental.' });
  }
  if (!value.remunerated && (value.taxTreatment || value.taxBasis)) {
    ctx.addIssue({ code: 'custom', path: ['taxTreatment'], message: 'Sin remuneración no hay tratamiento fiscal.' });
  }
});
export type TermsRequest = z.infer<typeof termsRequestSchema>;

export const termsDecisionSchema = z.object({
  version: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).optional()
}).strict();
export const termsCancelSchema = z.object({ version: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1), reason }).strict();

export const settleSchema = z.object({ reason, idempotencyKey: z.string().guid('Invalid uuid') }).strict();
export const reversalRequestSchema = z.object({ reason, idempotencyKey: z.string().guid('Invalid uuid') }).strict();
export const reversalDecisionSchema = z.object({
  version: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).optional()
}).strict();
export const reversalCancelSchema = z.object({ version: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1), reason }).strict();
export const historySchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(50).default(12)
}).strict();

export function fingerprint(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** UUID estable derivado de una semilla (clave idempotente de una pieza de la operación). */
export function derivedUuid(seed: string) {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

// --- Fechas de calendario como texto AAAA-MM-DD (aritmética en UTC, sin zona).
function parts(date: string) {
  if (!DATE.test(date)) throw new Error(`Fecha inválida: ${date}`);
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return { y, m, d };
}
function format(time: number) { return new Date(time).toISOString().slice(0, 10); }
export function addDays(date: string, days: number) {
  const { y, m, d } = parts(date);
  return format(Date.UTC(y, m - 1, d + days));
}
export function monthEnd(date: string) {
  const { y, m } = parts(date);
  return format(Date.UTC(y, m, 0));
}
export function quarterEnd(date: string) {
  const { y, m } = parts(date);
  return format(Date.UTC(y, Math.ceil(m / 3) * 3, 0));
}
export function periodEnd(date: string, frequency: PostingFrequency) {
  return frequency === 'QUARTERLY' ? quarterEnd(date) : monthEnd(date);
}
export function daysBetween(from: string, to: string) {
  const a = parts(from), b = parts(to);
  return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86_400_000) + 1;
}

/**
 * Tramos de devengo pendientes: meses calendario desde el cursor. Uno regular
 * por mes cerrado; con `until` (liquidación anticipada) también el último mes
 * parcial hasta ese día. Nunca un tramo que cruce de mes.
 */
export function accrualSegments(cursor: string, yesterday: string, until?: string) {
  const segments: Array<{ start: string; end: string; partial: boolean }> = [];
  let start = cursor;
  const limit = until ?? yesterday;
  while (start <= limit) {
    const end = monthEnd(start);
    if (end <= yesterday && end <= limit) segments.push({ start, end, partial: false });
    else if (until && limit <= yesterday) { segments.push({ start, end: limit, partial: true }); break; }
    else break;
    start = addDays(end, 1);
  }
  return segments;
}

/** Comparación exacta de importes decimales en texto (sin Number). */
export function moneyMinor(text: string) {
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole || '0') * 100n + BigInt((fraction + '00').slice(0, 2));
  return negative ? -value : value;
}
export function minorText(value: bigint) {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

export const INTEREST_BLOCK_LABELS = {
  FISCAL_TREATMENT_UNSUPPORTED: 'La acreditación requiere un tratamiento fiscal que el sistema no soporta o cuyo respaldo no está declarado. Los intereses debidos se conservan.',
  COMMERCIAL_UNAVAILABLE: 'Cuentas de Clientes no está habilitado comercialmente para esta empresa.',
  AUTHORIZATION_REQUIRED: 'La clase regulatoria de la cuenta no tiene autorización vigente.',
  ACCOUNTING_NOT_CONFIGURED: 'Faltan las cuentas contables de intereses (gasto, por pagar o pasivo de depósitos).',
  ACCOUNT_NOT_CREDITABLE: 'La cuenta no admite créditos en este momento (suspendida o restringida).',
  ACCOUNTING_PERIOD_CLOSED: 'El período contable de la fecha no admite el registro.',
  ACCOUNT_BUSY: 'La cuenta estaba en otra operación; se reintenta en la siguiente pasada.'
} as const;
export type InterestBlockReason = keyof typeof INTEREST_BLOCK_LABELS;
