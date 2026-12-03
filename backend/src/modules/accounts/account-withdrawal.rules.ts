import { z } from 'zod';
import { businessInstructionSchema, instructionKey } from '../business-savings/business-savings-operations.js';
import { amountText, fingerprint } from './account-ledger.rules.js';

/**
 * Retiros en efectivo de cuentas de clientes, fase 2C (schema 164).
 *
 * Solo el titular vigente identificado retira; representantes y terceros
 * quedan para una fase posterior. El importe es texto decimal exacto; los
 * billetes entregados se indican por denominación y el servidor los comprueba
 * contra la gaveta. Si el importe alcanza el umbral de doble control del
 * producto, el retiro es una solicitud que aprueba otra persona y se entrega
 * después; si no, se entrega en la misma operación.
 */
export const WITHDRAWAL_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'EXPIRED', 'CANCELLED', 'EXECUTED'] as const;
export type WithdrawalStatus = typeof WITHDRAWAL_STATUSES[number];

const lines = z.array(z.object({
  denominationId: z.string().guid('Invalid uuid'),
  quantity: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100000)
}).strict()).max(40);

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);

/** Solicitar (o, sin aprobación, entregar directamente) un retiro. */
export const withdrawalCreateSchema = z.object({
  holderClientId: z.string().guid('Invalid uuid'),
  amount: amountText,
  /** Para el retiro directo: caja propia y billetes entregados. */
  cashSessionId: z.string().guid('Invalid uuid').nullable().default(null),
  deliveredLines: lines.default([]),
  description: z.string().trim().max(300).nullable().default(null)
    .transform(value => value ? value : null),
  idempotencyKey: z.string().guid('Invalid uuid'),
  /** K5-B: firmantes autorizados de una empresa titular y su evidencia. */
  businessInstruction: businessInstructionSchema.nullable().default(null)
}).strict();
export type WithdrawalCreate = z.infer<typeof withdrawalCreateSchema>;

export const withdrawalDecisionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();

export const withdrawalRejectSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason
}).strict();

/** Entrega del efectivo de una solicitud aprobada. */
export const withdrawalExecuteSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  cashSessionId: z.string().guid('Invalid uuid').nullable().default(null),
  deliveredLines: lines.min(1, 'Indica las denominaciones entregadas.'),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export type WithdrawalExecute = z.infer<typeof withdrawalExecuteSchema>;

export const withdrawalListSchema = z.object({
  status: z.enum(WITHDRAWAL_STATUSES).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
});

const sortedLines = (items: WithdrawalCreate['deliveredLines']) =>
  [...items].sort((a, b) => a.denominationId.localeCompare(b.denominationId)).map(line => [line.denominationId, line.quantity]);

/** Huella de la solicitud: repetirla es un replay; otro contenido con la misma clave, un conflicto. */
export function withdrawalFingerprint(accountId: string, actorId: string, data: WithdrawalCreate): string {
  return fingerprint(['ACCOUNT_WITHDRAWAL', accountId, actorId, data.holderClientId, data.amount, data.cashSessionId,
    sortedLines(data.deliveredLines), data.description, ...(data.businessInstruction ? [instructionKey(data.businessInstruction)] : [])]);
}

/** Huella de la entrega de una solicitud aprobada. */
export function executionFingerprint(withdrawalId: string, actorId: string, data: WithdrawalExecute): string {
  return fingerprint(['ACCOUNT_WITHDRAWAL_EXECUTION', withdrawalId, actorId, data.cashSessionId, sortedLines(data.deliveredLines)]);
}
