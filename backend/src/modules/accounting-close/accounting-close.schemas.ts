import { z } from 'zod';
import { dateText, reasonText, sensitiveReasonText, uuid } from '../../shared/http/request-helpers.js';

const emptyToUndefined = (value: unknown) => (value === '' || value === null ? undefined : value);
const money = z.string().trim().regex(/^-?\d{1,15}(\.\d{1,2})?$/);
const currency = z.preprocess(emptyToUndefined, z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional());
const fiscalYear = z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(2000).max(2100);

export const yearEndSettingsSchema = z.object({
  resultAccountId: uuid,
  retainedEarningsAccountId: uuid
}).strict();

export const yearClosePreviewSchema = z.object({ fiscalYear, currency }).strict();

export const yearCloseSchema = z.object({
  fiscalYear,
  currency,
  reason: sensitiveReasonText(1000)
}).strict();

export const yearCloseReverseSchema = z.object({ reason: sensitiveReasonText(1000) }).strict();

export const adoptionStrategies = ['OPENING_BALANCE_DATE', 'HISTORICAL_REPLAY'] as const;

export const integritySchema = z.object({
  strategy: z.enum(adoptionStrategies),
  cutoverDate: dateText,
  currency
}).strict();

export const prepareAdoptionSchema = z.object({
  strategy: z.enum(adoptionStrategies),
  cutoverDate: dateText,
  currency,
  openingOffsetAccountId: z.preprocess(emptyToUndefined, uuid.optional()),
  bankBalances: z.array(z.object({
    bankAccountId: uuid,
    balance: money,
    evidence: reasonText(500)
  }).strict()).max(200).default([]),
  manualLines: z.array(z.object({
    accountId: uuid,
    branchId: uuid,
    direction: z.enum(['DEBIT', 'CREDIT']),
    amount: z.string().trim().regex(/^\d{1,15}(\.\d{1,2})?$/),
    evidence: reasonText(500)
  }).strict()).max(500).default([]),
  notes: z.preprocess(emptyToUndefined, z.string().trim().max(1000).optional())
}).strict().superRefine((value, context) => {
  if (value.strategy === 'OPENING_BALANCE_DATE' && !value.openingOffsetAccountId) {
    context.addIssue({ code: 'custom', path: ['openingOffsetAccountId'],
      message: 'Indica la cuenta de patrimonio que recibe la diferencia de apertura.' });
  }
});

export const cancelAdoptionSchema = z.object({ reason: sensitiveReasonText(1000) }).strict();

export const supportSchema = z.object({
  kind: z.enum(['RECEIPT', 'INVOICE', 'FISCAL_DOCUMENT', 'BANK_STATEMENT', 'CONTRACT', 'MINUTES', 'OTHER']),
  reference: z.string().trim().min(1).max(200),
  description: reasonText(500),
  contentSha256: z.preprocess(emptyToUndefined, z.string().trim().toLowerCase().regex(/^[0-9a-f]{64}$/).optional())
}).strict();

export const retentionSchema = z.object({
  retentionYears: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(50),
  legalBasis: reasonText(500)
}).strict();

export const idParamSchema = z.object({ id: uuid }).strict();
export const entryParamSchema = z.object({ entryId: uuid }).strict();
