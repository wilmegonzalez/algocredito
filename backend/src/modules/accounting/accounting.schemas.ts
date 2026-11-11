import { z } from 'zod';
import {
  dateText,
  reasonText,
  sensitiveReasonText,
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
  'LOAN_WORKOUT', 'PAYROLL_ACCRUAL', 'LOAN_BRANCH_TRANSFER',
  'CASH_TRANSFER_DISPATCH', 'CASH_TRANSFER_RECEIPT', 'LEGACY_CASH_REGULARIZATION',
  'MANUAL_JOURNAL', 'OPENING_BALANCE',
  'LOAN_INTEREST_ACCRUAL', 'LOAN_LATE_FEE_ACCRUAL', 'LOAN_FEE_RECOGNITION',
  'LOAN_FEE_AMORTIZATION', 'LOAN_CAPITALIZATION_REALIZATION', 'LOAN_CREDIT_LOSS_PROVISION',
  'LOAN_CHARGE_OFF', 'OPERATIONAL_EXPENSE', 'OPERATIONAL_EXPENSE_PAYMENT', 'PAYROLL_PAYMENT',
  'FISCAL_YEAR_CLOSE', 'FISCAL_YEAR_RESULT_TRANSFER', 'ADOPTION_OPENING',
  // 163/164: depósito y retiro de cuenta de cliente, asentados por roles.
  'CUSTOMER_ACCOUNT_DEPOSIT', 'CUSTOMER_ACCOUNT_WITHDRAWAL',
  // 169: transferencia interna entre cuentas de clientes, de pasivo a pasivo.
  'CUSTOMER_ACCOUNT_TRANSFER',
  // 170: cobro de préstamo desde una cuenta del cliente (débito al pasivo).
  'LOAN_PAYMENT_ACCOUNT',
  // 173: devengo (gasto contra intereses por pagar) y acreditación de intereses de ahorro.
  'ACCOUNT_INTEREST_ACCRUAL', 'ACCOUNT_INTEREST_CREDIT', 'ACCOUNT_FEE_CHARGE',
  // 189: depósito por transferencia bancaria o cheque (débito al banco receptor, crédito al pasivo).
  'CUSTOMER_ACCOUNT_BANK_DEPOSIT'
] as const;

/** Tipo y módulo de origen de un asiento del diario (139). */
export const journalEntryTypes = ['OPERATIONAL', 'MANUAL', 'OPENING_BALANCE', 'REVERSAL', 'CHECKPOINT', 'CLOSING'] as const;
export const journalSourceModules = ['PAYMENTS', 'LOANS', 'CASH', 'PAYROLL', 'ACCOUNTING', 'OTHER'] as const;

/*
 * Plan de cuentas (138). El código es texto (nunca un entero: «0100» y «100»
 * son cuentas distintas) y empieza por el de su cuenta padre. La clase se
 * hereda del padre; la naturaleza se elige porque no se deduce de la clase:
 * una contracuenta de activo es de naturaleza acreedora.
 */
const accountCode = z.string().trim().regex(
  /^[0-9]{1,20}$/, 'El código de la cuenta usa solo dígitos (hasta 20).'
);
const accountName = z.string().trim().min(3).max(140);
const accountDescription = z.preprocess(emptyToUndefined, z.string().trim().max(500).optional());
const currencyRestriction = z.preprocess(
  emptyToUndefined,
  currency.nullable().optional()
);

export const createAccountSchema = z.object({
  parentId: uuid,
  code: accountCode,
  name: accountName,
  normalSide: z.enum(['DEBIT', 'CREDIT']).optional(),
  isPostable: z.boolean().default(true),
  currencyRestriction,
  description: accountDescription
}).strict();

export const updateAccountSchema = z.object({
  name: accountName,
  description: accountDescription,
  isActive: z.boolean(),
  parentId: uuid.optional(),
  normalSide: z.enum(['DEBIT', 'CREDIT']).optional(),
  isPostable: z.boolean().optional(),
  currencyRestriction
}).strict();

export const accountingProfiles = ['RD_LENDING_SME', 'RD_SB_SUPERVISED', 'CUSTOM'] as const;
export const accountingFrameworks = ['IFRS_FOR_SMES', 'IFRS', 'OTHER'] as const;

/* Solo el peso dominicano está habilitado en esta fase (064). */
const baseCurrency = z.literal('DOP', {
  error: 'Por ahora la moneda base contable es el peso dominicano (DOP).'
});
const fiscalYearStartMonth = z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(12);
const frameworkEdition = z.string().trim().min(1).max(40);
const timezone = z.string().trim().min(1).max(80).refine((value) => {
  try {
    new Intl.DateTimeFormat('es-DO', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'Indica una zona horaria válida (por ejemplo America/Santo_Domingo).');

export const initializeSettingsSchema = z.object({
  accountingProfile: z.enum(accountingProfiles),
  baseCurrency: baseCurrency.optional(),
  fiscalYearStartMonth: fiscalYearStartMonth.optional(),
  accountingFramework: z.enum(accountingFrameworks).optional(),
  accountingFrameworkEdition: frameworkEdition.optional(),
  timezone: timezone.optional()
}).strict();

export const updateSettingsSchema = z.object({
  baseCurrency,
  fiscalYearStartMonth,
  accountingFramework: z.enum(accountingFrameworks),
  accountingFrameworkEdition: frameworkEdition,
  timezone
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
  'OFFICER_CASH_CONTROL',
  // 140: roles semánticos de la cartera devengada.
  'INTEREST_RECEIVABLE', 'LATE_FEE_RECEIVABLE', 'LOAN_FEE_RECEIVABLE', 'LOAN_FEE_INCOME',
  'LOAN_FEE_DEFERRED_INCOME', 'LOAN_FEE_PASS_THROUGH_PAYABLE', 'LOAN_FEE_TAX_PAYABLE',
  'LOAN_FEE_COST_RECOVERY', 'CREDIT_LOSS_EXPENSE', 'CREDIT_LOSS_ALLOWANCE',
  'CHARGE_OFF_LOSS_EXPENSE', 'CHARGED_OFF_RECOVERY_INCOME',
  // 163: pasivo de depósitos de clientes.
  'CUSTOMER_DEPOSITS_LIABILITY',
  // 173: gasto por intereses de ahorro e intereses por pagar a los titulares.
  'CUSTOMER_SAVINGS_INTEREST_EXPENSE', 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', 'CUSTOMER_ACCOUNT_FEE_INCOME'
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
/** Reabrir exige motivo (122) y, desde la 144, uno sustantivo: es una excepción auditada. */
export const reopenPeriodSchema = z.object({
  reason: sensitiveReasonText(1000)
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
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: dateText,
  to: dateText,
  limit: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(2000).optional())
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
  to: z.preprocess(emptyToUndefined, dateText.optional()),
  entryType: z.preprocess(emptyToUndefined, z.enum(journalEntryTypes).optional()),
  sourceModule: z.preprocess(emptyToUndefined, z.enum(journalSourceModules).optional()),
  sourceId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

// --- Diario general (139) --------------------------------------------------

const dateRange = <T extends { from: string; to: string }>(data: T, context: z.RefinementCtx) => {
  if (data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la inicial.'
    });
  }
};

/** Libro Diario: asientos del rango en orden de fecha y número, con sus líneas. */
export const journalBookSchema = z.object({
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  from: dateText,
  to: dateText,
  entryType: z.preprocess(emptyToUndefined, z.enum(journalEntryTypes).optional()),
  sourceModule: z.preprocess(emptyToUndefined, z.enum(journalSourceModules).optional()),
  page: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1)),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(500).default(100))
}).strict().superRefine(dateRange);

const manualLineAmount = z.preprocess(
  (value) => (value === '' || value === null || value === undefined ? '0' : String(value)),
  z.string().trim().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Indica un monto válido con hasta dos decimales.')
);

export const manualEntryLineSchema = z.object({
  accountId: uuid,
  debit: manualLineAmount,
  credit: manualLineAmount,
  description: z.preprocess(emptyToUndefined, z.string().trim().max(500).optional()),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  clientId: z.preprocess(emptyToUndefined, uuid.optional()),
  loanId: z.preprocess(emptyToUndefined, uuid.optional()),
  loanProductId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict().superRefine((line, context) => {
  const debit = Number(line.debit);
  const credit = Number(line.credit);
  if ((debit > 0) === (credit > 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['debit'],
      message: 'Cada línea lleva un débito o un crédito mayor que cero, no ambos.'
    });
  }
});

const manualEntryBody = {
  branchId: uuid,
  accountingDate: dateText,
  description: reasonText(500),
  lines: z.array(manualEntryLineSchema).min(2).max(200)
};

export const createManualEntrySchema = z.object({
  entryType: z.enum(['MANUAL', 'OPENING_BALANCE']).default('MANUAL'),
  ...manualEntryBody
}).strict();

export const updateManualEntrySchema = z.object({
  expectedVersion: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  ...manualEntryBody
}).strict();

export const manualEntryListSchema = z.object({
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  status: z.preprocess(emptyToUndefined, z.enum(['DRAFT', 'POSTED', 'CANCELED']).optional()),
  entryType: z.preprocess(emptyToUndefined, z.enum(['MANUAL', 'OPENING_BALANCE']).optional()),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

export const cancelManualEntrySchema = z.object({ reason }).strict();

export const reverseManualEntrySchema = z.object({
  reason,
  accountingDate: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

export const softClosePeriodSchema = z.object({ reason }).strict();

/** Reverso de asiento manual con dos personas (148). */
export const manualReversalListSchema = z.object({
  status: z.preprocess(emptyToUndefined, z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional()),
  manualEntryId: z.preprocess(emptyToUndefined, uuid.optional())
});
export const manualReversalDecisionSchema = z.object({
  reason: z.preprocess(emptyToUndefined, reason.optional())
}).strict();
export const manualReversalRejectionSchema = z.object({ reason }).strict();

// --- Cartera devengada (140) -----------------------------------------------

/** Clasificación de cargos. INTEREST y LATE_FEE son del motor; el resto, de productos. */
export const chargeCategories = [
  'INTEREST', 'LATE_FEE', 'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
] as const;
export const productChargeCategories = [
  'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
] as const;
export const feeTreatments = [
  'IMMEDIATE_INCOME', 'EFFECTIVE_INTEREST', 'RECEIVABLE', 'PASS_THROUGH', 'TAX'
] as const;

export const loanPolicySchema = z.object({
  recognitionBasis: z.enum(['ACCRUAL', 'CASH']),
  interestAccrualMethod: z.enum(['DAILY', 'DUE_DATE']),
  accrualSuspensionDays: z.preprocess(
    emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(3650).nullable().optional()
  ),
  feeTreatments: z.array(z.object({
    category: z.enum(productChargeCategories),
    treatment: z.enum(feeTreatments)
  }).strict()).max(productChargeCategories.length),
  changeReason: reason
}).strict().superRefine((data, context) => {
  const seen = new Set<string>();
  data.feeTreatments.forEach((rule, index) => {
    if (seen.has(rule.category)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['feeTreatments', index, 'category'],
        message: 'Cada clase de cargo tiene un solo tratamiento.'
      });
    }
    seen.add(rule.category);
  });
});

export const creditLossPolicySchema = z.object({
  exposureBase: z.enum(['PRINCIPAL', 'PRINCIPAL_AND_ACCRUED']),
  buckets: z.array(z.object({
    minDaysPastDue: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(36500),
    ratePercent: z.coerce.number().min(0).max(100)
  }).strict()).min(1).max(30),
  changeReason: reason
}).strict().superRefine((data, context) => {
  const days = data.buckets.map((bucket) => bucket.minDaysPastDue);
  if (new Set(days).size !== days.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'Dos tramos no pueden empezar el mismo día de atraso.'
    });
  }
});

export const loanAccountingRunSchema = z.object({
  kind: z.enum(['ACCRUAL', 'PROVISION'])
}).strict();

export const chargeOffRequestSchema = z.object({
  loanId: uuid,
  reason
}).strict();

export const chargeOffDecisionSchema = z.object({ reason }).strict();

export const chargeOffListSchema = z.object({
  status: z.preprocess(emptyToUndefined, z.enum(['REQUESTED', 'APPLIED', 'REJECTED']).optional()),
  loanId: z.preprocess(emptyToUndefined, uuid.optional())
}).strict();

export const portfolioComponents = ['PRINCIPAL', 'INTEREST', 'LATE_FEE', 'FEES'] as const;

export const portfolioReconciliationSchema = z.object({
  currency: z.preprocess(emptyToUndefined, currency.optional())
}).strict();

export const portfolioReconciliationLoansSchema = z.object({
  component: z.preprocess(emptyToUndefined, z.enum(portfolioComponents).optional()),
  onlyDifferences: z.preprocess(
    (value) => (value === undefined || value === '' ? true : value === true || value === 'true'),
    z.boolean()
  ),
  currency: z.preprocess(emptyToUndefined, currency.optional()),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(2000).default(500))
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
