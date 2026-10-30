import {dateTimeText} from '../../shared/zod-compat.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';

/**
 * Subledger de Cuentas de Clientes, fase 2A (schema 162).
 *
 * Los importes viajan siempre como texto decimal exacto con dos decimales:
 * la base (numeric) es la autoridad y nunca se pasa por Number. Los saldos se
 * derivan de movimientos confirmados; aquí no se calcula ningún saldo.
 */
export const MOVEMENT_DIRECTIONS = ['CREDIT', 'DEBIT'] as const;
export type MovementDirection = typeof MOVEMENT_DIRECTIONS[number];
export const HOLD_KINDS = ['ADMINISTRATIVE', 'OPERATIONAL'] as const;
export type HoldKind = typeof HOLD_KINDS[number];
export const HOLD_STATUSES = ['ACTIVE', 'RELEASED', 'CONSUMED', 'EXPIRED'] as const;

/**
 * Saldos del subledger. Las operaciones monetarias son el depósito y el retiro
 * en efectivo (163/164, con Caja y Contabilidad), la transferencia interna (169,
 * sin Caja) y el pago de préstamos del titular desde la cuenta (170, el cobro
 * canónico de Préstamos). Los intereses de ahorro (173) se acreditan solo desde su
 * período liquidado; no son una operación del cajero y no cambian este contrato.
 * Las comisiones siguen sin implementar.
 */
export const LEDGER_STATE = {
  balanceSource: 'SUBLEDGER',
  monetaryOperations: 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS'
} as const;

/** Columnas de saldo actual para listados y detalle de cuentas. */
export const accountBalanceColumns = `customer_account_ledger_balance_162(a.tenant_id, a.id)::text AS "ledgerBalance",
  customer_account_held_balance_162(a.tenant_id, a.id)::text AS "heldBalance",
  customer_account_minimum_balance_162(a.tenant_id, a.id)::text AS "minimumBalance",
  (customer_account_ledger_balance_162(a.tenant_id, a.id) - customer_account_held_balance_162(a.tenant_id, a.id)
    - customer_account_minimum_balance_162(a.tenant_id, a.id))::numeric(20,2)::text AS "availableBalance"`;

/** Importe positivo con hasta 16 enteros y 2 decimales, normalizado a 2 decimales. */
export const amountText = z.string().trim()
  .regex(/^\d{1,16}(\.\d{1,2})?$/, 'Importe inválido: usa hasta dos decimales.')
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return `${BigInt(whole!).toString()}.${fraction.padEnd(2, '0')}`;
  })
  .refine(value => value !== '0.00', 'El importe debe ser mayor que cero.');

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);
const sourceToken = (max: number) => z.string().regex(new RegExp(`^[a-z][a-z0-9_.-]{1,${max - 1}}$`));

export const movementListSchema = z.object({
  from: z.string().date().optional(),
  to: z.string().date().optional(),
  type: z.string().regex(/^[A-Z][A-Z0-9_]{2,31}$/).optional(),
  direction: z.enum(MOVEMENT_DIRECTIONS).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(25)
}).strict().superRefine((data, context) => {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'El final del período es anterior a su inicio.' });
  }
});

export const balanceQuerySchema = z.object({
  asOf: z.string().date().optional()
}).strict();

export const holdListSchema = z.object({
  status: z.enum(HOLD_STATUSES).optional()
}).strict();

/** Retención administrativa colocada por una persona (API). */
export const holdCreateSchema = z.object({
  amount: amountText,
  reason,
  expiresAt: dateTimeText({ offset: true }).optional().nullable().transform(value => value ?? null),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();

export const holdReleaseSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason
}).strict();

/**
 * Contrato interno para fases posteriores (2B/2C): un movimiento solo se
 * registra dentro de la transacción de su operación de Caja/Contabilidad.
 * No hay ruta HTTP que lo invoque en 2A.
 */
export const movementInputSchema = z.object({
  tenantId: z.string().guid('Invalid uuid'),
  accountId: z.string().guid('Invalid uuid'),
  movementType: z.string().regex(/^[A-Z][A-Z0-9_]{2,31}$/),
  direction: z.enum(MOVEMENT_DIRECTIONS),
  amount: amountText,
  currency: z.string().regex(/^[A-Z]{3}$/),
  operationalDate: z.string().date(),
  actorId: z.string().guid('Invalid uuid'),
  sourceModule: sourceToken(40),
  sourceType: sourceToken(60),
  sourceId: z.string().guid('Invalid uuid').nullable().default(null),
  idempotencyKey: z.string().guid('Invalid uuid'),
  documentReferences: z.array(z.object({
    kind: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/),
    reference: z.string().trim().min(1).max(80)
  }).strict()).max(20).default([]),
  description: z.string().trim().max(500).nullable().default(null),
  correlationId: z.string().trim().max(120).nullable().default(null),
  accountingEventId: z.string().guid('Invalid uuid').nullable().default(null),
  reversalOf: z.string().guid('Invalid uuid').nullable().default(null),
  consumedHoldId: z.string().guid('Invalid uuid').nullable().default(null)
}).strict();
export type MovementInput = z.input<typeof movementInputSchema>;

export const reserveInputSchema = z.object({
  tenantId: z.string().guid('Invalid uuid'),
  accountId: z.string().guid('Invalid uuid'),
  amount: amountText,
  currency: z.string().regex(/^[A-Z]{3}$/),
  actorId: z.string().guid('Invalid uuid'),
  reason,
  sourceModule: sourceToken(40),
  sourceType: sourceToken(60),
  sourceId: z.string().guid('Invalid uuid').nullable().default(null),
  expiresAt: dateTimeText({ offset: true }).nullable().default(null),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export type ReserveInput = z.input<typeof reserveInputSchema>;

/** Huella estable de un comando para distinguir un reintento de otra operación. */
export function fingerprint(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
