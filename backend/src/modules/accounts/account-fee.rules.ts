import { z } from 'zod';
import { fingerprint } from './account-ledger.rules.js';

/**
 * Comisión de mantenimiento mensual de cuentas (188).
 *
 * Una tarifa por producto con vigencia desde el primer día de un mes, aprobada por otra persona,
 * con el tratamiento fiscal exento declarado y su respaldo. El proceso automático cobra cada mes
 * vencido: si el saldo al cierre del mes alcanza el monto de exención, no cobra; si no hay
 * disponible suficiente (sin bajar del mínimo), no cobra y lo anota. Nunca deja deuda.
 */
export const FEE_REQUIRED_SCHEMA_VERSION = 188;
export const FEE_CHARGE_STATUSES = ['CHARGED', 'WAIVED', 'NOT_CHARGED_FUNDS', 'NOT_CHARGED_STATUS', 'REVERSED'] as const;

const money = z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Importe inválido: usa hasta dos decimales.')
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return `${BigInt(whole!).toString()}.${fraction.padEnd(2, '0')}`;
  });
const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);
const version = z.number().refine(Number.isInteger, 'Expected integer, received float').min(1);

export const feeTermsRequestSchema = z.object({
  /** 0.00 deja de cobrar desde la vigencia. */
  monthlyFee: money,
  waiverBalance: money.nullable().default(null),
  taxTreatment: z.enum(['EXEMPT_DOCUMENTED']).nullable().default(null),
  /** Documento que respalda la exención (resolución, norma o consulta). */
  taxBasis: z.string().trim().max(500).nullable().default(null).transform(value => value ? value : null),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-01$/, 'La vigencia empieza el primer día de un mes.'),
  reason,
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict().superRefine((data, context) => {
  const charges = data.monthlyFee !== '0.00';
  if (charges && (data.taxTreatment === null || (data.taxBasis ?? '').length < 3)) {
    context.addIssue({ code: 'custom', path: ['taxBasis'],
      message: 'Para cobrar, declara la exención fiscal de la comisión y su respaldo.' });
  }
  if (!charges && (data.waiverBalance !== null || data.taxTreatment !== null || data.taxBasis !== null)) {
    context.addIssue({ code: 'custom', path: ['monthlyFee'], message: 'Sin comisión no hay exención ni tratamiento fiscal.' });
  }
  if (data.waiverBalance === '0.00') {
    context.addIssue({ code: 'custom', path: ['waiverBalance'], message: 'El monto de exención debe ser mayor que cero.' });
  }
});
export type FeeTermsRequest = z.infer<typeof feeTermsRequestSchema>;

export const feeDecisionSchema = z.object({
  version,
  reason: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();
export const feeCancelSchema = z.object({ version, reason }).strict();
export const feeRefundRequestSchema = z.object({ reason, idempotencyKey: z.string().guid('Invalid uuid') }).strict();
export const feeHistorySchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(60).default(12)
}).strict();

export function feeTermsFingerprint(productId: string, actorId: string, data: FeeTermsRequest): string {
  return fingerprint(['ACCOUNT_FEE_TERMS', productId, actorId, data.monthlyFee, data.waiverBalance, data.taxTreatment,
    data.taxBasis, data.effectiveFrom, data.reason]);
}

/** Primer día del mes de una fecha ISO y último día de ese mes. */
export function monthStart(day: string): string { return `${day.slice(0, 7)}-01`; }
export function monthEndOf(start: string): string {
  const [year, month] = start.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}
export function nextMonth(start: string): string {
  const [year, month] = start.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

/** Exacto en centavos, sin Number. */
export function cents(text: string): bigint {
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
}
