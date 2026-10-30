import { z } from 'zod';
import { dateText, uuid, reasonText } from '../../shared/http/request-helpers.js';

const optionalUuid = z.union([uuid, z.literal('')]).default('');
const optionalDate = z.union([dateText, z.literal('')]).default('');

export const agingLoansQuerySchema = z.object({
  bucketCode: z.string().trim().toUpperCase().max(40).default(''),
  search: z.string().trim().max(120).default(''),
  productId: optionalUuid,
  collectorId: optionalUuid,
  branchId: optionalUuid,
  geography: z.string().trim().max(120).default(''),
  guaranteeType: z.string().trim().toUpperCase().max(80).default(''),
  currency: z.union([
    z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    z.literal('')
  ]).default(''),
  minimumBalance: z.coerce.number().min(0).max(999_999_999).optional(),
  maximumBalance: z.coerce.number().min(0).max(999_999_999).optional(),
  collectionStatus: z.enum([
    '', 'NO_MANAGEMENT', 'MANAGED', 'FOLLOW_UP_DUE',
    'PROMISE_ACTIVE', 'PROMISE_BROKEN'
  ]).default(''),
  dueFrom: optionalDate,
  dueTo: optionalDate,
  promiseStatus: z.enum(['', 'NONE', 'ACTIVE', 'BROKEN']).default(''),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict().superRefine((data, context) => {
  if (
    data.minimumBalance !== undefined
    && data.maximumBalance !== undefined
    && data.maximumBalance < data.minimumBalance
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumBalance'],
      message: 'El saldo máximo debe ser igual o mayor que el saldo mínimo.'
    });
  }
  if (data.dueFrom && data.dueTo && data.dueTo < data.dueFrom) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['dueTo'],
      message: 'La fecha final debe ser igual o posterior a la inicial.'
    });
  }
});

export const agingHistoryQuerySchema = z.object({
  currency: z.union([
    z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
    z.literal('')
  ]).default(''),
  months: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(2).max(36).default(12)
}).strict();

const bucketSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,40}$/),
  name: z.string().trim().min(2).max(100),
  minDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(10_000),
  maxDays: z.union([
    z.null(),
    z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(10_000)
  ]),
  sortOrder: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100)
}).strict();

export const updateAgingBucketsSchema = z.object({
  buckets: z.array(bucketSchema).min(2).max(20),
  reason: reasonText(1000)
}).strict().superRefine((data, context) => {
  const ordered = [...data.buckets].sort(
    (left, right) => left.minDays - right.minDays
  );
  if (new Set(data.buckets.map((item) => item.code)).size !== data.buckets.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'No repitas códigos de rangos.'
    });
  }
  if (
    new Set(data.buckets.map((item) => item.sortOrder)).size
    !== data.buckets.length
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'No repitas el orden de los rangos.'
    });
  }
  if (ordered[0]?.minDays !== 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'El primer rango debe iniciar en cero días.'
    });
  }
  ordered.forEach((item, index) => {
    if (item.maxDays !== null && item.maxDays < item.minDays) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['buckets', index, 'maxDays'],
        message: 'El límite final no puede ser menor que el inicial.'
      });
    }
    const previous = ordered[index - 1];
    if (
      previous
      && (previous.maxDays === null || item.minDays !== previous.maxDays + 1)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['buckets', index, 'minDays'],
        message: 'Los rangos deben ser continuos y no pueden solaparse.'
      });
    }
  });
  if (ordered.filter((item) => item.maxDays === null).length !== 1) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'Debe existir exactamente un último rango sin límite final.'
    });
  }
  if (ordered.at(-1)?.maxDays !== null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['buckets'],
      message: 'El último rango debe incluir todos los días restantes.'
    });
  }
});

export type AgingLoanFilters = z.infer<typeof agingLoansQuerySchema>;
export type AgingBucketInput = z.infer<typeof bucketSchema>;
