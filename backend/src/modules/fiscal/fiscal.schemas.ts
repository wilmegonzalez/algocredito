import { z } from 'zod';
import { dateText, reasonText, uuid } from '../../shared/http/request-helpers.js';
import { FISCAL_CHARGE_CATEGORIES, FISCAL_DOCUMENT_TYPE_CODES } from './fiscal.logic.js';

const money = z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/);
const optionalMoney = money.default('0');
const rate = z.string().trim().regex(/^\d{1,3}(\.\d{1,4})?$/).refine((value) => Number(value) <= 100);
const reason = reasonText(500);
const documentType = z.enum(FISCAL_DOCUMENT_TYPE_CODES as [string, ...string[]]);
const ncf = z.string().trim().toUpperCase().regex(/^(B[0-9]{10}|E[0-9]{12})$/);
const fiscalYear = z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(2000).max(2100);
const statementProfile = z.enum(['A1_B1', 'A2_B2']);
const twoDigits = (pattern: RegExp) => z.string().trim().regex(pattern);

export const taxProfileSchema = z.object({
  effectiveFrom: dateText,
  economicActivityCode: z.string().trim().regex(/^[0-9]{4,10}$/).nullable().optional(),
  economicActivity: z.string().trim().min(2).max(200),
  sector: z.enum(['FINANCIAL_NON_BANK', 'FINANCIAL_SUPERVISED', 'COMMERCE', 'SERVICES', 'OTHER']),
  taxRegime: z.enum(['ORDINARY', 'RST', 'SPECIAL']),
  ir2StatementProfile: statementProfile.nullable().optional(),
  fiscalIssuerMode: z.enum(['NONE', 'NCF', 'ECF', 'MIXED']),
  itbisRegistered: z.boolean(),
  consumerIdThreshold: money.default('250000.00'),
  fiscalYearEndMonth: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').refine((value) => [3, 6, 9, 12].includes(value)),
  changeReason: reason
}).strict();

export const taxCodeSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  effectiveFrom: dateText,
  taxKind: z.enum(['ITBIS', 'ISR', 'ISC', 'OTHER']),
  treatment: z.enum(['TAXABLE', 'EXEMPT', 'NOT_SUBJECT', 'WITHHOLDING']),
  rate,
  appliesTo: z.enum(['SALE', 'PURCHASE', 'BOTH']),
  description: reasonText(300),
  legalBasis: z.string().trim().max(300).nullable().optional(),
  changeReason: reason
}).strict();

export const chargeRuleSchema = z.object({
  chargeCategory: z.enum(FISCAL_CHARGE_CATEGORIES as [string, ...string[]]),
  taxCode: z.string().trim().toUpperCase(),
  itemKind: z.enum(['GOODS', 'SERVICES']).default('SERVICES'),
  incomeType: twoDigits(/^0[1-6]$/),
  changeReason: reason
}).strict();

export const taxAccountSchema = z.object({
  purpose: z.enum(['ITBIS_OUTPUT', 'ITBIS_INPUT', 'ITBIS_WITHHELD_BY_US', 'ISR_WITHHELD_BY_US',
    'ITBIS_WITHHELD_BY_THIRD', 'ISR_WITHHELD_BY_THIRD']),
  accountId: uuid
}).strict();

export const sequenceSchema = z.object({
  documentType,
  rangeFrom: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  rangeTo: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  validUntil: dateText.nullable().optional(),
  authorizationReference: z.string().trim().min(3).max(80)
}).strict().refine((value) => value.rangeTo >= value.rangeFrom, { path: ['rangeTo'], message: 'Rango inválido.' });

const voidReasonCode = twoDigits(/^(0[1-9]|10)$/);

export const voidSchema = z.object({
  voidDate: dateText,
  voidReasonCode,
  reason
}).strict();

export const paymentDocumentSchema = z.object({
  documentType,
  exchangeRate: z.string().trim().regex(/^\d{1,12}(\.\d{1,6})?$/).optional(),
  idempotencyKey: uuid
}).strict();

export const paymentBatchSchema = z.object({
  from: dateText,
  to: dateText,
  documentType,
  exchangeRates: z.record(z.string().regex(/^[A-Z]{3}$/), z.string().regex(/^\d{1,12}(\.\d{1,6})?$/)).optional()
}).strict();

const lineSchema = z.object({
  description: reasonText(300),
  itemKind: z.enum(['GOODS', 'SERVICES']),
  taxCode: z.string().trim().toUpperCase(),
  baseAmount: money,
  itbisAmount: optionalMoney
}).strict();

const counterpartySchema = z.object({
  idType: z.enum(['RNC', 'CEDULA', 'FOREIGN', 'NONE']),
  taxId: z.string().trim().max(20).nullable().optional(),
  name: z.string().trim().max(200).nullable().optional(),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).nullable().optional()
}).strict();

const documentBase = {
  branchId: uuid,
  documentType,
  issueDate: dateText,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('DOP'),
  exchangeRate: z.string().trim().regex(/^\d{1,12}(\.\d{1,6})?$/).default('1'),
  counterparty: counterpartySchema,
  expenseType: twoDigits(/^(0[1-9]|1[01])$/).nullable().optional(),
  incomeType: twoDigits(/^0[1-6]$/).nullable().optional(),
  paymentMethod: z.enum(['CASH', 'BANK', 'CARD', 'CREDIT', 'GIFT_CERTIFICATE', 'SWAP', 'OTHER']),
  paymentDate: dateText.nullable().optional(),
  withholdingDate: dateText.nullable().optional(),
  itbisWithheld: optionalMoney,
  itbisToCost: optionalMoney,
  isrWithheld: optionalMoney,
  isrWithholdingType: twoDigits(/^0[1-9]$/).nullable().optional(),
  selectiveTax: optionalMoney,
  otherTaxes: optionalMoney,
  legalTip: optionalMoney,
  operationalExpenseId: uuid.nullable().optional(),
  modifiedDocumentId: uuid.nullable().optional(),
  modifiedNcf: ncf.nullable().optional(),
  replacesDocumentId: uuid.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  lines: z.array(lineSchema).min(1).max(100),
  idempotencyKey: uuid
};

/** Comprobante de un proveedor (606). */
export const receivedDocumentSchema = z.object({ ...documentBase, ncf }).strict();

/** Comprobante emitido a mano: compras, gastos menores, exterior, notas. */
export const issuedDocumentSchema = z.object(documentBase).strict();

export const documentListSchema = z.object({
  from: dateText.optional(),
  to: dateText.optional(),
  direction: z.enum(['ISSUED', 'RECEIVED']).optional(),
  documentType: documentType.optional(),
  status: z.enum(['VALID', 'VOIDED']).optional(),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(500).default(200)
}).strict();

export const reportPeriodSchema = z.object({
  period: z.string().trim().regex(/^[0-9]{4}(0[1-9]|1[0-2])$/)
}).strict();

export const reportCodeSchema = z.enum(['606', '607', '608', '609']);

export const exportSchema = z.object({
  period: z.string().trim().regex(/^[0-9]{4}([0-9]{2})?$/)
}).strict();

export const fileExportSchema = z.object({
  filingReference: z.string().trim().min(3).max(120)
}).strict();

export const exportListSchema = z.object({
  report: z.enum(['606', '607', '608', '609', 'IR2']).optional(),
  period: z.string().trim().regex(/^[0-9]{4}([0-9]{2})?$/).optional()
}).strict();

export const yearQuerySchema = z.object({
  year: fiscalYear,
  profile: statementProfile.optional()
}).strict();

export const ir2LineSchema = z.object({
  fiscalYear,
  statementProfile,
  annex: z.enum(['A1', 'B1', 'A2', 'B2']),
  lineCode: z.string().trim().regex(/^[A-Za-z0-9.\-]{1,20}$/),
  description: reasonText(300),
  section: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'COST', 'EXPENSE']),
  sortOrder: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(100000).default(0)
}).strict();

export const ir2MappingSchema = z.object({
  fiscalYear,
  statementProfile,
  accountId: uuid,
  ir2LineId: uuid
}).strict();

export const adjustmentSchema = z.object({
  fiscalYear,
  kind: z.enum(['NON_DEDUCTIBLE_EXPENSE', 'DEPRECIATION_DIFFERENCE', 'EXEMPT_INCOME', 'NON_TAXABLE_INCOME',
    'PRIOR_YEAR_LOSS', 'OTHER']),
  direction: z.enum(['POSITIVE', 'NEGATIVE']),
  amount: money,
  accountId: uuid.nullable().optional(),
  ir2LineId: uuid.nullable().optional(),
  description: reasonText(500),
  idempotencyKey: uuid
}).strict();

export const depreciationSchema = z.object({
  fiscalYear,
  assetReference: z.string().trim().min(1).max(80),
  assetDescription: reasonText(300),
  dgiiCategory: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(3),
  accountId: uuid.nullable().optional(),
  bookDepreciation: money,
  fiscalDepreciation: money
}).strict();

export const nondeductibleSchema = z.object({
  accountId: uuid,
  percent: rate.refine((value) => Number(value) > 0),
  reason,
  fromFiscalYear: fiscalYear,
  changeReason: reason
}).strict();

export const voidFactSchema = z.object({ reason }).strict();
