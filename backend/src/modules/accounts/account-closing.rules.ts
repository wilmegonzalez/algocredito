import { createHash } from 'node:crypto';
import { businessInstructionSchema, instructionKey } from '../business-savings/business-savings-operations.js';
import { z } from 'zod';
import { fingerprint } from './account-ledger.rules.js';

/**
 * Cierre de una cuenta con saldo en un paso (187).
 *
 * Liquida los intereses pendientes hasta ayer, entrega todo el saldo al titular en
 * caja (un retiro) o a otra cuenta suya (una transferencia) y cierra la cuenta, con
 * las mismas reglas, permisos, límites y aprobaciones que esas operaciones. Si el
 * importe alcanza el umbral de doble control, la entrega es una solicitud que aprueba
 * otra persona y el cierre se completa después.
 */
export const CLOSING_METHODS = ['CASH', 'TRANSFER'] as const;
export const CLOSING_STATUSES = ['PENDING', 'COMPLETED', 'CANCELLED'] as const;

const lines = z.array(z.object({
  denominationId: z.string().guid('Invalid uuid'),
  quantity: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100000)
}).strict()).max(40);
const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);
/** Importe exacto con hasta dos decimales; admite 0.00 (cuenta ya en cero). */
const balanceText = z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/, 'Importe inválido: usa hasta dos decimales.')
  .transform(value => {
    const [whole, fraction = ''] = value.split('.');
    return `${BigInt(whole!).toString()}.${fraction.padEnd(2, '0')}`;
  });
const version = z.number().refine(Number.isInteger, 'Expected integer, received float').min(1);

export const closingCreateSchema = z.object({
  /** Versión de la cuenta que se revisó. */
  version,
  method: z.enum(CLOSING_METHODS),
  /** Titular vigente presente: quien recibe el saldo. */
  holderClientId: z.string().guid('Invalid uuid'),
  /** Saldo más intereses por liquidar que se mostraron; si cambió, no se ejecuta nada. */
  expectedAmount: balanceText,
  destinationAccountId: z.string().guid('Invalid uuid').nullable().default(null),
  cashSessionId: z.string().guid('Invalid uuid').nullable().default(null),
  deliveredLines: lines.default([]),
  reason,
  idempotencyKey: z.string().guid('Invalid uuid'),
  /** K5-B: firmantes con el acto expreso de cierre (ACCOUNT_CLOSE) de una empresa titular. */
  businessInstruction: businessInstructionSchema.nullable().default(null)
}).strict().superRefine((data, context) => {
  if ((data.method === 'TRANSFER') !== (data.destinationAccountId !== null)) {
    context.addIssue({ code: 'custom', path: ['destinationAccountId'],
      message: 'Indica la cuenta de destino solo cuando el saldo se entrega por transferencia.' });
  }
  if (data.method === 'TRANSFER' && (data.cashSessionId !== null || data.deliveredLines.length)) {
    context.addIssue({ code: 'custom', path: ['deliveredLines'], message: 'Una transferencia no entrega efectivo.' });
  }
});
export type ClosingCreate = z.infer<typeof closingCreateSchema>;

/** Completar un cierre pendiente: entregar el efectivo aprobado (si falta) y cerrar. */
export const closingCompleteSchema = z.object({
  version,
  cashSessionId: z.string().guid('Invalid uuid').nullable().default(null),
  deliveredLines: lines.default([]),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export type ClosingComplete = z.infer<typeof closingCompleteSchema>;

export const closingCancelSchema = z.object({ version, reason }).strict();

const sortedLines = (items: ClosingCreate['deliveredLines']) =>
  [...items].sort((a, b) => a.denominationId.localeCompare(b.denominationId)).map(line => [line.denominationId, line.quantity]);

export function closingFingerprint(accountId: string, actorId: string, data: ClosingCreate): string {
  return fingerprint(['ACCOUNT_CLOSING', accountId, actorId, data.version, data.method, data.holderClientId, data.expectedAmount,
    data.destinationAccountId, data.cashSessionId, sortedLines(data.deliveredLines), data.reason,
    ...(data.businessInstruction ? [instructionKey(data.businessInstruction)] : [])]);
}

/** Claves derivadas, estables por cierre: un reintento recupera la misma liquidación y la misma entrega. */
export function derivedKey(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
