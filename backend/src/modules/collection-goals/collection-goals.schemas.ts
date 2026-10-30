import { z } from 'zod';
import { dateText, uuid, reasonText } from '../../shared/http/request-helpers.js';

export const goalMetricSchema = z.enum([
  'TOTAL_COLLECTED',
  'PRINCIPAL_RECOVERED',
  'INTEREST_COLLECTED',
  'LATE_FEE_RECOVERED',
  'PAYMENT_COUNT',
  'LOANS_REGULARIZED',
  'CLIENTS_CONTACTED',
  'PROMISES_KEPT',
  'OVERDUE_PORTFOLIO_RECOVERED',
  'AGING_BALANCE_REDUCTION'
]);

export const goalScopeSchema = z.enum([
  'ORGANIZATION',
  'TEAM',
  'COLLECTOR',
  'USER',
  'BRANCH',
  'SEGMENT',
  'PRODUCT',
  'GEOGRAPHY'
]);

const monthText = z.string().regex(
  /^\d{4}-(0[1-9]|1[0-2])$/,
  'Indica el mes con formato AAAA-MM.'
);

function isLeapYear(year: number) {
  return year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
}

export function monthlyPeriod(month: string) {
  const parts = month.split('-');
  const year = Number(parts[0]);
  const monthNumber = Number(parts[1]);
  const days = [
    31,
    isLeapYear(year) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31
  ];
  return {
    startsOn: `${month}-01`,
    endsOn: `${month}-${String(days[monthNumber - 1] ?? 31).padStart(2, '0')}`
  };
}

const geographySchema = z.object({
  province: z.string().trim().max(120).default(''),
  municipality: z.string().trim().max(120).default(''),
  sector: z.string().trim().max(160).default('')
}).strict().prefault({}).transform((geography) =>
  Object.fromEntries(
    Object.entries(geography).filter(([, value]) => value.length > 0)
  )
);

const metricConfigSchema = z.object({
  agingBucketCodes: z.array(
    z.string().trim().min(1).max(60)
  ).max(20).default([])
}).strict().prefault({});

const goalFields = {
  name: z.string().trim().min(2).max(140),
  month: monthText,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  metricType: goalMetricSchema,
  targetValue: z.coerce.number().positive().max(999_999_999_999),
  scopeType: goalScopeSchema,
  scopeUserId: z.union([uuid, z.literal(''), z.null()]).default(null),
  scopeTargetId: z.union([uuid, z.literal(''), z.null()]).default(null),
  branchIds: z.array(uuid).max(50).default([]),
  segmentId: z.union([uuid, z.literal(''), z.null()]).default(null),
  productId: z.union([uuid, z.literal(''), z.null()]).default(null),
  geography: geographySchema,
  metricConfig: metricConfigSchema,
  startsOn: dateText,
  endsOn: dateText,
  observations: z.string().trim().max(2000).default('')
};

function validateGoal(
  data: z.infer<z.ZodObject<typeof goalFields>>,
  context: z.RefinementCtx
) {
  const expectedPeriod = monthlyPeriod(data.month);
  if (
    data.startsOn !== expectedPeriod.startsOn
    || data.endsOn !== expectedPeriod.endsOn
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endsOn'],
      message:
        'La fecha inicial y final deben abarcar el mes completo seleccionado.'
    });
  }
  const countMetrics = new Set([
    'PAYMENT_COUNT',
    'LOANS_REGULARIZED',
    'CLIENTS_CONTACTED',
    'PROMISES_KEPT'
  ]);
  if (countMetrics.has(data.metricType) && !Number.isInteger(data.targetValue)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetValue'],
      message: 'Las metas de cantidad requieren un número entero.'
    });
  }
  const expected = {
    user: ['COLLECTOR', 'USER'].includes(data.scopeType),
    target: data.scopeType === 'TEAM',
    branches: data.scopeType === 'BRANCH',
    segment: data.scopeType === 'SEGMENT',
    product: data.scopeType === 'PRODUCT',
    geography: data.scopeType === 'GEOGRAPHY'
  };
  if (expected.user !== Boolean(data.scopeUserId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scopeUserId'],
      message: expected.user ? 'Selecciona el usuario responsable.' : 'Este alcance no utiliza usuario.'
    });
  }
  if (expected.target !== Boolean(data.scopeTargetId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scopeTargetId'],
      message: expected.target ? 'Selecciona el equipo.' : 'Este alcance no utiliza equipo.'
    });
  }
  if (expected.branches !== (data.branchIds.length > 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchIds'],
      message: expected.branches
        ? 'Selecciona al menos una sucursal.'
        : 'Este alcance no utiliza sucursales.'
    });
  }
  if (expected.segment !== Boolean(data.segmentId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['segmentId'],
      message: expected.segment ? 'Selecciona el segmento de cartera.' : 'Este alcance no utiliza segmento.'
    });
  }
  if (expected.product !== Boolean(data.productId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['productId'],
      message: expected.product ? 'Selecciona el producto.' : 'Este alcance no utiliza producto.'
    });
  }
  const hasGeography = Object.values(data.geography).some(Boolean);
  if (expected.geography !== hasGeography) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['geography'],
      message: expected.geography
        ? 'Indica al menos provincia, municipio o sector.'
        : 'Este alcance no utiliza ubicación.'
    });
  }
  if (
    data.metricType === 'AGING_BALANCE_REDUCTION'
    && data.metricConfig.agingBucketCodes.length === 0
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['metricConfig', 'agingBucketCodes'],
      message: 'Selecciona al menos un rango de antigüedad.'
    });
  }
}

export const createGoalSchema = z.object({
  ...goalFields,
  status: z.enum(['DRAFT', 'ACTIVE']).default('DRAFT')
}).strict().superRefine(validateGoal);

export const updateGoalSchema = z.object(goalFields)
  .strict()
  .superRefine(validateGoal);

export const listGoalsQuerySchema = z.object({
  month: z.union([monthText, z.literal('')]).default(''),
  status: z.enum(['', 'DRAFT', 'ACTIVE', 'CLOSED', 'CANCELED']).default(''),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();

export const cancelGoalSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const closeGoalSchema = z.object({
  reason: reasonText(1000)
}).strict();

const blankToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === ''
    ? undefined
    : value;

const optionalQueryText = (maximum: number) =>
  z.preprocess(
    blankToUndefined,
    z.string().trim().max(maximum).optional()
  ).transform((value) => value ?? '');

const optionalQueryEnum = <Values extends [string, ...string[]]>(
  values: Values
) => z.preprocess(
  blankToUndefined,
  z.enum(values).optional()
).transform((value) => value ?? '');

const optionalQueryBoolean = z.preprocess(
  blankToUndefined,
  z.union([
    z.boolean(),
    z.enum(['true', 'false']).transform((value) => value === 'true')
  ]).optional()
).transform((value) => value ?? false);

export const goalDetailQuerySchema = z.object({
  responsibleUserId: z.preprocess(
    blankToUndefined,
    uuid.optional()
  ).transform((value) => value ?? ''),
  from: z.preprocess(
    blankToUndefined,
    dateText.optional()
  ).transform((value) => value ?? ''),
  to: z.preprocess(
    blankToUndefined,
    dateText.optional()
  ).transform((value) => value ?? ''),
  search: optionalQueryText(120),
  status: optionalQueryEnum(['CONFIRMED', 'VOIDED']),
  channel: optionalQueryEnum(['CASH', 'TRANSFER', 'CARD', 'OTHER']),
  paymentType: optionalQueryEnum(['INSTALLMENT', 'PRINCIPAL']),
  unassignedOnly: optionalQueryBoolean,
  page: z.preprocess(
    blankToUndefined,
    z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).optional()
  ).transform((value) => value ?? 1),
  limit: z.preprocess(
    blankToUndefined,
    z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).optional()
  ).transform((value) => value ?? 25)
}).strict().superRefine((data, context) => {
  if (data.from && data.to && data.from > data.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final debe ser igual o posterior a la fecha inicial.'
    });
  }
});

export const regularizePaymentAttributionSchema = z.object({
  collectedByUserId: z.union([uuid, z.null()]),
  collectorIsRecorder: z.boolean().default(false),
  reason: reasonText(1000)
}).strict();

export type GoalInput = z.infer<typeof createGoalSchema>;
export type GoalMetric = z.infer<typeof goalMetricSchema>;
