import { z } from 'zod';
import { dateText, reasonText, uuid } from '../../shared/http/request-helpers.js';

const money = z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/);
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);

export const bankAccountSchema = z.object({
  branchId: uuid,
  name: z.string().trim().min(2).max(140),
  currency,
  glAccountId: uuid
}).strict();

export const expenseSchema = z.object({
  branchId: uuid,
  businessDate: dateText,
  currency,
  // Concepto del gasto: es la descripción de su asiento, como la de un asiento manual.
  description: reasonText(500),
  expenseAccountId: uuid,
  taxAccountId: uuid.optional(),
  withholdingAccountId: uuid.optional(),
  payableAccountId: uuid.optional(),
  paidFromBankAccountId: uuid.optional(),
  baseAmount: money,
  taxAmount: money.default('0'),
  withholdingAmount: money.default('0'),
  idempotencyKey: uuid
}).strict().superRefine((value, context) => {
  if (Boolean(value.payableAccountId) === Boolean(value.paidFromBankAccountId)) {
    context.addIssue({ code: 'custom', path: ['payableAccountId'],
      message: 'Indica cuenta por pagar o banco de pago directo.' });
  }
  if (value.taxAmount !== '0' && value.taxAmount !== '0.00' && !value.taxAccountId) {
    context.addIssue({ code: 'custom', path: ['taxAccountId'], message: 'Indica cuenta de impuesto.' });
  }
  if (value.withholdingAmount !== '0' && value.withholdingAmount !== '0.00'
      && !value.withholdingAccountId) {
    context.addIssue({ code: 'custom', path: ['withholdingAccountId'],
      message: 'Indica cuenta de retención.' });
  }
});

export const bankExpensePaymentSchema = z.object({
  bankAccountId: uuid,
  businessDate: dateText,
  idempotencyKey: uuid
}).strict();

export const reconciliationSchema = z.object({
  bankAccountId: uuid,
  statementDate: dateText,
  statementBalance: z.string().trim().regex(/^-?\d{1,12}(\.\d{1,2})?$/)
}).strict();

export const reconciliationMatchSchema = z.object({
  journalLineId: uuid,
  bankDate: dateText,
  bankReference: z.string().trim().min(1).max(160)
}).strict();
