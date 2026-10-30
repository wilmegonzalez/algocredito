import { z } from 'zod';
import { amountText, fingerprint } from './account-ledger.rules.js';

/**
 * Depósitos en efectivo a cuentas de clientes, fase 2B (schema 163).
 *
 * Solo el titular vigente identificado deposita; terceros quedan para una
 * fase posterior. El importe es texto decimal exacto; los billetes se indican
 * por denominación y el servidor calcula lo recibido y el cambio.
 */
const lines = z.array(z.object({
  denominationId: z.string().guid('Invalid uuid'),
  quantity: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100000)
}).strict()).max(40);

export const depositCreateSchema = z.object({
  depositorClientId: z.string().guid('Invalid uuid'),
  amount: amountText,
  cashSessionId: z.string().guid('Invalid uuid').nullable().default(null),
  receivedLines: lines.min(1, 'Indica las denominaciones recibidas.'),
  changeLines: lines.default([]),
  description: z.string().trim().max(300).nullable().default(null)
    .transform(value => value ? value : null),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export type DepositCreate = z.infer<typeof depositCreateSchema>;

export const depositListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
});

const sortedLines = (items: DepositCreate['receivedLines']) =>
  [...items].sort((a, b) => a.denominationId.localeCompare(b.denominationId)).map(line => [line.denominationId, line.quantity]);

/** Huella del comando: el mismo depósito repetido es un replay; otro contenido, un conflicto. */
export function depositFingerprint(accountId: string, actorId: string, data: DepositCreate): string {
  return fingerprint(['ACCOUNT_DEPOSIT', accountId, actorId, data.depositorClientId, data.amount, data.cashSessionId,
    sortedLines(data.receivedLines), sortedLines(data.changeLines), data.description]);
}
