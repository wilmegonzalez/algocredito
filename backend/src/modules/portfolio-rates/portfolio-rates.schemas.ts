import { z } from 'zod';
import { dateText, uuid } from '../../shared/http/request-helpers.js';
import { booleanQueryFlag } from '../../shared/http/query-flags.js';

const optionalUuid = z.union([uuid, z.literal('')]).default('');
const optionalDate = z.union([dateText, z.literal('')]).default('');

const portfolioRateQueryObject = {
  weightingBasis: z.enum([
    'OUTSTANDING_PRINCIPAL',
    'ORIGINAL_DISBURSED'
  ]).default('OUTSTANDING_PRINCIPAL'),
  includePaid: booleanQueryFlag(false),
  currency: z.union([
    z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    z.literal('')
  ]).default(''),
  productId: optionalUuid,
  collectorId: optionalUuid,
  status: z.string().trim().toUpperCase().max(40).default(''),
  riskLevel: z.enum([
    '', 'CURRENT', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'
  ]).default(''),
  agingBucketCode: z.string().trim().toUpperCase().max(40).default(''),
  guaranteeType: z.string().trim().toUpperCase().max(80).default(''),
  disbursedFrom: optionalDate,
  disbursedTo: optionalDate,
  branchId: optionalUuid,
  segmentId: optionalUuid
};

function validateDates(
  data: { disbursedFrom: string; disbursedTo: string },
  context: z.RefinementCtx
) {
  if (
    data.disbursedFrom
    && data.disbursedTo
    && data.disbursedTo < data.disbursedFrom
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['disbursedTo'],
      message: 'La fecha final debe ser igual o posterior a la inicial.'
    });
  }
}

export const portfolioRateQuerySchema = z.object(portfolioRateQueryObject)
  .strict()
  .superRefine(validateDates);

export const portfolioRateHistoryQuerySchema = z.object({
  ...portfolioRateQueryObject,
  months: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(2).max(36).default(12)
}).strict().superRefine(validateDates);

export type PortfolioRateFilters = z.infer<typeof portfolioRateQuerySchema> & {
  assignedOnly: boolean;
  currentUserId: string;
  operationalDate: string;
  segmentLoanIds: string[] | null;
};
