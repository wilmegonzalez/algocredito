import { z } from 'zod';
import {
  dateText,
  reasonText,
  uuid
} from '../../shared/http/request-helpers.js';

const emptyToUndefined = (value: unknown) => (
  value === '' || value === null ? undefined : value
);

const currency = z.string().trim().toUpperCase().regex(
  /^[A-Z]{3}$/,
  'La moneda debe usar un código de tres letras.'
);

/* Un motivo contable es un motivo: el mismo umbral que el resto. */
const reason = reasonText(500);

/** Los montos contables viajan como texto decimal exacto: nunca punto flotante. */
const moneyText = z.string().trim().regex(
  /^\d{1,12}(\.\d{1,2})?$/,
  'Indica un monto válido con hasta dos decimales.'
);

export const accountingOperationTypes = [
  'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_FUNDING', 'CASHIER_FUNDING',
  'CASHIER_FUND_RETURN', 'OFFICER_FUND_RETURN', 'LOAN_PAYMENT',
  'LOAN_DISBURSEMENT', 'CASH_INFLOW', 'CASH_OUTFLOW', 'CASH_TRANSFER',
  'OVERAGE', 'SHORTAGE', 'BANK_DEPOSIT', 'BANK_WITHDRAWAL',
  'CASHIER_SHORTAGE', 'CASHIER_OVERAGE', 'OFFICER_SHORTAGE', 'OFFICER_OVERAGE',
  'LOAN_PAYMENT_BANK', 'LOAN_PAYMENT_CARD', 'LOAN_DISBURSEMENT_CASH'
] as const;

/*
 * LOAN_WORKOUT y PAYROLL_ACCRUAL (121) se asientan por roles, no por mapeo:
 * no admiten un par débito/crédito fijo, así que no entran en el esquema de
 * mapeos, pero sí en los filtros de asientos y hechos.
 */
export const accountingEntryOperationTypes = [
  ...accountingOperationTypes, 'CASHIER_CLOSURE', 'VAULT_CLOSURE',
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL'
] as const;

export const createAccountSchema = z.object({
  code: z.string().trim().regex(/^[0-9A-Za-z-]{1,20}$/, 'Usa solo letras, números y guiones.'),
  name: z.string().trim().min(3).max(140),
  accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']),
  normalBalance: z.enum(['DEBIT', 'CREDIT']),
  description: z.preprocess(emptyToUndefined, z.string().trim().max(500).optional())
}).strict();

export const updateAccountSchema = z.object({
  name: z.string().trim().min(3).max(140),
  description: z.preprocess(emptyToUndefined, z.string().trim().max(500).optional()),
  isActive: z.boolean()
}).strict();

export const saveMappingSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  operationType: z.enum(accountingOperationTypes),
  currency,
  debitAccountId: uuid,
  creditAccountId: uuid,
  changeReason: reason
}).strict().superRefine((data, context) => {
  if (data.debitAccountId === data.creditAccountId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['creditAccountId'],
      message: 'La cuenta débito y la cuenta crédito no pueden ser la misma.'
    });
  }
});

export const accountingAccountRoles = [
  'LOAN_PRINCIPAL_RECEIVABLE', 'INTEREST_INCOME', 'LATE_FEE_INCOME',
  'OTHER_CHARGE_INCOME', 'PAYMENT_CASH_CONTROL', 'PAYMENT_BANK_CONTROL',
  'PAYMENT_CARD_CONTROL', 'WORKOUT_CAPITALIZATION', 'WORKOUT_PRINCIPAL_WRITEDOWN',
  'PAYROLL_EXPENSE', 'PAYROLL_NET_PAYABLE', 'PAYROLL_DEDUCTIONS_PAYABLE',
  'EMPLOYEE_ADVANCES_RECEIVABLE', 'VAULT_CASH_CONTROL', 'CASHIER_CASH_CONTROL',
  'OFFICER_CASH_CONTROL'
] as const;
export const saveAccountRoleSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  roleCode: z.enum(accountingAccountRoles),
  currency,
  accountId: uuid,
  changeReason: reason
}).strict();
export const eventListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['PENDING', 'UNMAPPED', 'READY', 'POSTED', 'REVERSED', 'CANCELED', 'NO_GL_EFFECT']).optional()
  ),
  sourceType: z.preprocess(emptyToUndefined, z.string().trim().max(40).optional()),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();
export const closePeriodSchema = z.object({
  reason
}).strict();
/** Reabrir exige motivo (122): sin él la base tampoco lo admite. */
export const reopenPeriodSchema = z.object({
  reason
}).strict();
export const trialBalanceSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  from: dateText,
  to: dateText
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});
export const ledgerSchema = z.object({
  accountId: uuid,
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: dateText,
  to: dateText,
  limit: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(2000).optional())
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});
export const cashReconciliationSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  currency: z.preprocess(emptyToUndefined, currency.optional())
}).strict();

export const entryListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  operationType: z.preprocess(
    emptyToUndefined, z.enum(accountingEntryOperationTypes).optional()
  ),
  status: z.preprocess(emptyToUndefined, z.enum(['POSTED', 'REVERSED']).optional()),
  sourceType: z.preprocess(emptyToUndefined, z.string().trim().max(40).optional()),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

export const unmappedListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(emptyToUndefined, z.enum(['PENDING', 'RESOLVED', 'CANCELED']).optional())
}).strict();

/** Cobertura de hechos y conciliación de cartera (121). */
export const coverageSchema = z.object({
  from: dateText,
  to: dateText
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});
export const loanReconciliationSchema = z.object({
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  branchId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const reportSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: dateText,
  to: dateText,
  groupBy: z.enum(['BRANCH', 'OPERATION_TYPE', 'CURRENCY']).default('BRANCH')
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

export const reconciliationSchema = z.object({
  branchId: uuid,
  currency
}).strict();

export const unaccountedSchema = z.object({
  from: dateText,
  to: dateText
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

export const createExportSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  format: z.enum(['CSV', 'JSON']).default('CSV'),
  from: dateText,
  to: dateText,
  currency: z.preprocess(emptyToUndefined, currency.optional())
}).strict().superRefine((data, context) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
});

export { moneyText as accountingMoneyText };
