import { z } from 'zod';
import { amountText, fingerprint } from './account-ledger.rules.js';
import { PAYMENT_INTENT_PATTERN } from '../payments/payment-intent.js';

/**
 * Pagos de préstamos desde cuentas de clientes, fase 2F (schema 170).
 *
 * El cliente acude a la institución y autoriza en persona que se use el saldo de
 * una cuenta de su titularidad para pagar cuotas o abonar a capital de un
 * préstamo en el que figura como prestatario. El cajero lo registra: el cobro es
 * el canónico de Préstamos (mismo reparto, recibo REC y contabilidad) con la
 * cuenta como fuente de fondos, y la cuenta se debita en la misma transacción
 * (comprobante MOV). Desde el umbral del producto es una solicitud con reserva
 * que decide otra persona. Sin Caja, CJ ni EG.
 */
export const LOAN_PAYMENT_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'EXECUTED', 'REVERSED'] as const;
export type LoanPaymentStatus = typeof LOAN_PAYMENT_STATUSES[number];

/** Cómo consta la autorización del titular durante la atención presencial. */
export const AUTHORIZATION_METHODS = ['SIGNED_FORM', 'IN_PERSON_CONFIRMATION'] as const;

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);

export const loanPaymentCreateSchema = z.object({
  loanId: z.string().guid('Invalid uuid'),
  amount: amountText,
  paymentType: z.enum(['INSTALLMENT', 'PRINCIPAL']).default('INSTALLMENT'),
  principalStrategy: z.enum(['REDUCE_TERM', 'REDUCE_PAYMENT']).nullable().default(null),
  notes: z.string().trim().max(500).nullable().default(null).transform(value => value ? value : null),
  idempotencyKey: z.string().guid('Invalid uuid'),
  /**
   * Cierre 2H (2H-01): huella de la previsualización que se confirmó con el titular.
   * El cobro solo se registra si, con el préstamo bloqueado, el reparto sigue siendo
   * ese; si otro cobro (un débito automático) cambió el préstamo, 409 sin escribir.
   */
  expectedIntent: z.string().regex(PAYMENT_INTENT_PATTERN, 'Revisa el resumen del pago antes de confirmarlo.'),
  authorization: z.object({
    /** Quien atiende confirma que verificó la identidad del titular presente. */
    identityVerified: z.literal(true, { error: 'Confirma que verificaste la identidad del titular.' }),
    method: z.enum(AUTHORIZATION_METHODS),
    /** Número de formulario firmado o constancia: identifica esta autorización y no se reutiliza. */
    reference: z.string().trim().min(3, 'Indica la referencia de la autorización del titular.').max(120),
    notes: z.string().trim().max(500).nullable().default(null).transform(value => value ? value : null)
  }).strict()
}).strict().superRefine((data, context) => {
  if (data.paymentType === 'PRINCIPAL' && !data.principalStrategy) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['principalStrategy'],
      message: 'Selecciona si deseas reducir el plazo o el monto de la cuota.' });
  }
  if (data.paymentType === 'INSTALLMENT' && data.principalStrategy) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['principalStrategy'],
      message: 'La estrategia solo corresponde a los abonos a capital.' });
  }
});
export type LoanPaymentCreate = z.infer<typeof loanPaymentCreateSchema>;

export const loanPaymentDecisionSchema = z.object({
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason: z.string().trim().max(1000).nullable().default(null).transform(value => value ? value : null)
}).strict();

export const loanPaymentRejectSchema = z.object({ version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1), reason }).strict();

export const loanPaymentListSchema = z.object({
  status: z.enum(LOAN_PAYMENT_STATUSES).optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  pageSize: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(20)
}).strict();

export const loanPaymentContextSchema = z.object({ loanId: z.string().guid('Invalid uuid') }).strict();

/**
 * Huella de la solicitud: repetirla es un replay; otro contenido con la misma clave, un conflicto.
 * Desde el cierre 2H incluye la intención confirmada: así una solicitud pendiente queda atada al
 * reparto que vio quien la registró, y la aprobación lo comprueba recalculándolo (ver
 * `approveLoanPayment`). El débito automático no lleva intención y conserva su huella.
 */
export function loanPaymentFingerprint(accountId: string, actorId: string,
  data: Omit<LoanPaymentCreate, 'expectedIntent'> & { expectedIntent?: string | null }): string {
  return fingerprint(['ACCOUNT_LOAN_PAYMENT', accountId, actorId, data.loanId, data.amount, data.paymentType,
    data.principalStrategy ?? '', data.notes ?? '', data.authorization.method, data.authorization.reference,
    data.authorization.notes ?? '', ...(data.expectedIntent ? [data.expectedIntent] : [])]);
}

/** Tipo de movimiento del subledger según el tipo de cobro. */
export function loanMovementType(paymentType: 'INSTALLMENT' | 'PRINCIPAL') {
  return paymentType === 'PRINCIPAL' ? 'LOAN_PRINCIPAL_PAYMENT' as const : 'LOAN_PAYMENT' as const;
}

/** Últimos cuatro caracteres del documento del titular, para la constancia de identidad. */
export function documentLast4(value: string | null | undefined): string | null {
  const raw = String(value ?? '').replace(/[^0-9A-Za-z]/g, '');
  return raw ? raw.slice(-4) : null;
}
