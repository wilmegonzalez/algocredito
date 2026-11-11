import { z } from 'zod';
import { amountText, fingerprint } from './account-ledger.rules.js';

/**
 * Depósitos por transferencia bancaria y por cheque (189), decisiones D1–D13 del propietario.
 *
 * Registrar una transferencia o un cheque no acredita nada: el dinero entra solo cuando otra persona confirma en el
 * banco que llegó (o que el cheque se cobró). Hasta entonces no es saldo ni disponible. Rechazo, devolución del
 * cheque y vencimiento cierran el registro sin efecto financiero. Después de acreditar, un reverso lo pide una persona
 * con la reserva de fondos y lo aprueba otra; sin fondos queda como incidencia, nunca como sobregiro.
 */
export const BANK_DEPOSIT_REQUIRED_SCHEMA_VERSION = 189;
export const BANK_DEPOSIT_CHANNELS = ['TRANSFER', 'CHECK'] as const;
export const BANK_DEPOSIT_STATUSES = ['RECEIVED', 'CREDITED', 'REJECTED', 'RETURNED', 'EXPIRED', 'REVERSED'] as const;
/** Un reverso pedido espera la decisión de otra persona hasta siete días; su reserva vence con él. */
export const BANK_DEPOSIT_REVERSAL_DAYS = 7;

const optionalText = (max: number) => z.string().trim().max(max).nullable().default(null).transform(value => value ? value : null);
const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);
const version = z.number().refine(Number.isInteger, 'Expected integer, received float').min(1);

/** Igual que la base (`account_bank_ref_norm_189`): solo letras y números, en mayúsculas. */
export function normalizeBankRef(value: string | null | undefined): string | null {
  const normalized = (value ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return normalized || null;
}

export const bankDepositRegisterSchema = z.object({
  channel: z.enum(BANK_DEPOSIT_CHANNELS),
  bankAccountId: z.string().guid('Invalid uuid'),
  amount: amountText,
  /** Referencia del banco (transferencia) o de la boleta de depósito (cheque). */
  bankReference: optionalText(60),
  /** Fecha informada por el banco o del depósito del cheque; nunca la de la acreditación (D6). */
  valueDate: z.string().date(),
  payerName: z.string().trim().min(2, 'Indica el ordenante o librador.').max(160),
  payerDocument: optionalText(30),
  payerBank: optionalText(80),
  checkAccount: optionalText(40),
  checkNumber: optionalText(30),
  note: optionalText(1000),
  representedOf: z.string().guid('Invalid uuid').nullable().default(null),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict().superRefine((data, context) => {
  if (data.channel === 'TRANSFER') {
    if (!normalizeBankRef(data.bankReference)) {
      context.addIssue({ code: 'custom', path: ['bankReference'], message: 'Indica la referencia bancaria de la transferencia.' });
    }
    if (data.checkAccount || data.checkNumber || data.representedOf) {
      context.addIssue({ code: 'custom', path: ['checkNumber'], message: 'Una transferencia no lleva datos de cheque.' });
    }
  } else {
    for (const [field, label] of [['payerBank', 'el banco librado'], ['checkAccount', 'la cuenta del cheque'], ['checkNumber', 'el número del cheque']] as const) {
      if (!normalizeBankRef(data[field])) context.addIssue({ code: 'custom', path: [field], message: `Indica ${label}.` });
    }
  }
});
export type BankDepositRegister = z.infer<typeof bankDepositRegisterSchema>;

export const bankDepositConfirmSchema = z.object({
  statementCreditId: z.string().uuid().optional(),
  version,
  /** Dónde se vio el dinero en el banco: extracto, línea, aviso de crédito o cobro del cheque. */
  bankConfirmation: z.string().trim().min(5, 'Indica dónde verificaste el dinero en el banco.').max(1000)
}).strict();
export const bankDepositCloseSchema = z.object({ version, reason }).strict();
export const bankDepositReversalRequestSchema = z.object({
  reason,
  /** Aviso del banco: transferencia retirada, cheque devuelto después de acreditar o error. */
  evidence: z.string().trim().min(5, 'Indica el aviso del banco.').max(2000),
  idempotencyKey: z.string().guid('Invalid uuid')
}).strict();
export const bankDepositReversalDecisionSchema = z.object({ version, reason: optionalText(1000) }).strict();
export const bankDepositListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();

export function bankDepositFingerprint(accountId: string, actorId: string, data: BankDepositRegister): string {
  return fingerprint(['ACCOUNT_BANK_DEPOSIT', accountId, actorId, data.channel, data.bankAccountId, data.amount,
    normalizeBankRef(data.bankReference), data.valueDate, data.payerName, data.payerDocument, normalizeBankRef(data.payerBank),
    normalizeBankRef(data.checkAccount), normalizeBankRef(data.checkNumber), data.note, data.representedOf]);
}

/** Deja ver los últimos cuatro caracteres de un documento o cuenta de terceros. */
export function maskTail(value: string | null): string | null {
  if (!value) return null;
  const clean = value.trim();
  return clean.length <= 4 ? '•'.repeat(clean.length) : `${'•'.repeat(Math.min(clean.length - 4, 8))}${clean.slice(-4)}`;
}
