import { z } from 'zod';
import { businessInstructionSchema, instructionKey } from '../business-savings/business-savings-operations.js';
import { amountText, fingerprint } from './account-ledger.rules.js';

/**
 * Transferencias internas entre cuentas de clientes, fase 2E (schema 169).
 *
 * Una transferencia mueve fondos de una cuenta de origen a una de destino de
 * la misma empresa, sucursal y moneda, sin efectivo: un hecho contable de
 * pasivo a pasivo y dos movimientos del subledger (débito TRANSFER_OUT y
 * crédito TRANSFER_IN) que comparten ese hecho. Solo el titular vigente de la
 * cuenta de origen dispone de sus fondos; el destino puede ser de otro cliente.
 * Si el importe alcanza el umbral de aprobación del producto de origen, la
 * transferencia es una solicitud con reserva que decide otra persona.
 */
export const TRANSFER_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'EXECUTED'] as const;
export type TransferStatus = typeof TRANSFER_STATUSES[number];
export const TRANSFER_REVERSAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'EXECUTED', 'REVIEW_REQUIRED'] as const;

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);

/** Solicitar (o, bajo el umbral, ejecutar directamente) una transferencia. */
export const transferCreateSchema = z.object({
  /** Titular vigente de la cuenta de origen: quien dispone de los fondos. */
  holderClientId: z.string().guid('Invalid uuid'),
  destinationAccountId: z.string().guid('Invalid uuid'),
  amount: amountText,
  concept: z.string().trim().min(3, 'Indica el concepto de la transferencia.').max(300),
  idempotencyKey: z.string().guid('Invalid uuid'),
  /** K5-B: firmantes autorizados de una empresa titular y su evidencia. */
  businessInstruction: businessInstructionSchema.nullable().default(null)
}).strict();
export type TransferCreate = z.infer<typeof transferCreateSchema>;

export const transferDecisionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();

export const transferRejectSchema = z.object({ version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1), reason }).strict();

export const transferListSchema = z.object({
  status: z.enum(TRANSFER_STATUSES).optional(),
  direction: z.enum(['OUTGOING', 'INCOMING']).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();

/** Búsqueda del destino por número exacto: no enumera cuentas ni expone documentos. */
export const destinationLookupSchema = z.object({
  accountNumber: z.string().trim().min(3).max(40)
}).strict();

export const transferReversalRequestSchema = z.object({
  reason,
  evidence: z.string().trim().min(10, 'Describe la evidencia del reverso (al menos 10 caracteres).').max(2000),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export type TransferReversalRequest = z.infer<typeof transferReversalRequestSchema>;

export const transferReversalListSchema = z.object({
  status: z.enum(TRANSFER_REVERSAL_STATUSES).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();

/** Huella de la solicitud: repetirla es un replay; otro contenido con la misma clave, un conflicto. */
export function transferFingerprint(originAccountId: string, actorId: string, data: TransferCreate): string {
  return fingerprint(['ACCOUNT_TRANSFER', originAccountId, actorId, data.holderClientId, data.destinationAccountId,
    data.amount, data.concept, ...(data.businessInstruction ? [instructionKey(data.businessInstruction)] : [])]);
}

export function transferReversalFingerprint(transferId: string, actorId: string, data: TransferReversalRequest): string {
  return fingerprint(['ACCOUNT_TRANSFER_REVERSAL', transferId, actorId, data.reason, data.evidence]);
}

/** «Ana Pérez» → «A** P****»: identifica al beneficiario sin exponerlo completo. */
export function maskName(first: string | null | undefined, last: string | null | undefined): string {
  const mask = (word: string) => word.length <= 1 ? word : `${word[0]}${'*'.repeat(Math.min(word.length - 1, 6))}`;
  return [first, last].filter(Boolean).join(' ').split(/\s+/).filter(Boolean).map(mask).join(' ');
}

/** Últimos cuatro dígitos del número de cuenta, para el estado de cuenta y el comprobante del otro titular. */
export function maskAccountNumber(value: string): string {
  return value.length <= 4 ? value : `••••${value.slice(-4)}`;
}
