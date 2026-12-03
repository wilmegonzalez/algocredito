import { z } from 'zod';
import { dateText, uuid } from '../../shared/http/request-helpers.js';

const emptyToUndefined = (value: unknown) => (value === '' || value === null ? undefined : value);
const optionalUuid = z.preprocess(emptyToUndefined, uuid.optional());
const optionalDate = z.preprocess(emptyToUndefined, dateText.optional());

export const STATEMENTS = [
  'JOURNAL', 'GENERAL_LEDGER', 'TRIAL_BALANCE', 'BALANCE_SHEET', 'INCOME_STATEMENT', 'EQUITY_CHANGES',
  'CASH_FLOW', 'PORTFOLIO_SUBLEDGER'
] as const;
export type StatementCode = typeof STATEMENTS[number];

export const statementParamSchema = z.object({ statement: z.enum(STATEMENTS) }).strict();

export const statementQuerySchema = z.object({
  from: optionalDate,
  to: optionalDate,
  periodId: optionalUuid,
  comparison: z.preprocess(emptyToUndefined, z.enum(['NONE', 'PREVIOUS_PERIOD', 'PREVIOUS_YEAR']).default('NONE')),
  ytd: z.preprocess((value) => value === 'true' || value === true || value === '1', z.boolean()).default(false),
  currency: z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional()),
  branchId: optionalUuid,
  productId: optionalUuid,
  officerUserId: optionalUuid,
  cashRegisterId: optionalUuid,
  bankAccountId: optionalUuid,
  accountId: optionalUuid,
  scale: z.preprocess(emptyToUndefined, z.enum(['CENTS', 'UNITS', 'THOUSANDS']).default('CENTS')),
  page: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1)),
  limit: z.preprocess(emptyToUndefined, z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1000).default(200)),
  format: z.preprocess(emptyToUndefined, z.enum(['pdf', 'xlsx', 'csv']).optional())
}).strict().superRefine((value, context) => {
  if (!value.periodId && !value.to) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'Indica la fecha de corte o el período.' });
  }
  if (value.from && value.to && value.from > value.to) {
    context.addIssue({ code: 'custom', path: ['from'], message: 'La fecha inicial es posterior a la final.' });
  }
});
export type StatementQuery = z.infer<typeof statementQuerySchema>;

export const lineParamSchema = z.object({
  statement: z.enum(['BALANCE_SHEET', 'INCOME_STATEMENT', 'CASH_FLOW']),
  lineId: z.string().regex(/^([0-9a-f-]{36}|UNMAPPED-[A-Z]+)$/i)
}).strict();

export const accountParamSchema = z.object({ accountId: uuid }).strict();

export const reportLineSchema = z.object({
  statement: z.enum(['BALANCE_SHEET', 'INCOME_STATEMENT', 'CASH_FLOW']),
  lineKey: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  label: z.string().trim().min(1).max(160),
  section: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE', 'OPERATING', 'INVESTING', 'FINANCING']),
  sortOrder: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(100000).default(0)
}).strict();

export const reportLineUpdateSchema = z.object({
  label: z.string().trim().min(1).max(160).optional(),
  sortOrder: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(100000).optional(),
  isActive: z.boolean().optional()
}).strict();

export const reportMappingSchema = z.object({
  statement: z.enum(['BALANCE_SHEET', 'INCOME_STATEMENT']),
  accountId: uuid,
  reportLineId: uuid
}).strict();

export const cashFlowRuleSchema = z.object({
  reportLineId: uuid,
  accountId: optionalUuid,
  roleCode: z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z_]{3,40}$/).optional()),
  operationType: z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z_]{3,40}$/).optional()),
  accountType: z.preprocess(emptyToUndefined, z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE']).optional())
}).strict().refine((value) => value.accountId || value.roleCode || value.operationType || value.accountType,
  { message: 'Indica al menos una cuenta, rol, tipo de operación o clase.' });

export const cashEquivalentSchema = z.object({
  accountId: optionalUuid,
  roleCode: z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z_]{3,40}$/).optional())
}).strict().refine((value) => Boolean(value.accountId) !== Boolean(value.roleCode),
  { message: 'Indica una cuenta o un rol.' });

export const idParamSchema = z.object({ id: uuid }).strict();
