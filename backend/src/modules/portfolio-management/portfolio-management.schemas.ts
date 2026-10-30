import { z } from 'zod';
import { dateText, uuid, reasonText } from '../../shared/http/request-helpers.js';
import { booleanQueryFlag } from '../../shared/http/query-flags.js';

const optionalMoney = z.preprocess(
  (value) => (
    value === null
    || value === undefined
    || (typeof value === 'string' && value.trim() === '')
      ? null
      : value
  ),
  z.union([
    z.null(),
    z.coerce.number().min(0).max(999_999_999)
  ])
).default(null);
const optionalDate = z.union([dateText, z.literal(''), z.null()]).default(null);
const uuidList = z.array(uuid).max(100).default([]);
const textList = z.array(z.string().trim().min(1).max(100)).max(100).default([]);

export const portfolioCriteriaSchema = z.object({
  search: z.string().trim().max(120).default(''),
  originalAmountMin: optionalMoney,
  originalAmountMax: optionalMoney,
  principalBalanceMin: optionalMoney,
  principalBalanceMax: optionalMoney,
  overdueAmountMin: optionalMoney,
  overdueAmountMax: optionalMoney,
  agingBucketCodes: textList,
  productIds: uuidList,
  guaranteeTypes: textList,
  guaranteeMode: z.enum(['ANY', 'WITH', 'WITHOUT']).default('ANY'),
  collateralValueMin: optionalMoney,
  collateralValueMax: optionalMoney,
  balanceToCollateralRatioMin: optionalMoney,
  balanceToCollateralRatioMax: optionalMoney,
  province: z.string().trim().max(120).default(''),
  municipality: z.string().trim().max(120).default(''),
  sector: z.string().trim().max(160).default(''),
  collectorIds: uuidList,
  loanStatuses: textList,
  riskLevels: z.array(z.enum([
    'CURRENT', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'
  ])).max(5).default([]),
  currencies: z.array(
    z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/)
  ).max(20).default([]),
  disbursedFrom: optionalDate,
  disbursedTo: optionalDate,
  nextDueFrom: optionalDate,
  nextDueTo: optionalDate,
  promiseStatus: z.enum(['ANY', 'NONE', 'ACTIVE', 'BROKEN']).default('ANY'),
  contactStatus: z.enum(['ANY', 'NONE', 'RECENT', 'STALE']).default('ANY'),
  noManagementDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(3650).default(30),
  branchId: z.union([uuid, z.literal(''), z.null()]).default(null),
  routeId: z.union([uuid, z.literal(''), z.null()]).default(null),
  campaignId: z.union([uuid, z.literal(''), z.null()]).default(null)
}).strict().superRefine((data, context) => {
  const ranges: Array<[keyof typeof data, keyof typeof data, string]> = [
    ['originalAmountMin', 'originalAmountMax', 'monto original'],
    ['principalBalanceMin', 'principalBalanceMax', 'saldo de capital'],
    ['overdueAmountMin', 'overdueAmountMax', 'monto vencido'],
    ['collateralValueMin', 'collateralValueMax', 'valor de garantía'],
    [
      'balanceToCollateralRatioMin',
      'balanceToCollateralRatioMax',
      'relación saldo/garantía'
    ]
  ];
  for (const [minimumKey, maximumKey, label] of ranges) {
    const minimum = data[minimumKey] as number | null;
    const maximum = data[maximumKey] as number | null;
    if (minimum !== null && maximum !== null && maximum < minimum) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [maximumKey],
        message: `El máximo de ${label} debe ser igual o mayor que el mínimo.`
      });
    }
  }
  const dateRanges: Array<[keyof typeof data, keyof typeof data, string]> = [
    ['disbursedFrom', 'disbursedTo', 'desembolso'],
    ['nextDueFrom', 'nextDueTo', 'vencimiento']
  ];
  for (const [fromKey, toKey, label] of dateRanges) {
    const from = data[fromKey] as string | null;
    const to = data[toKey] as string | null;
    if (from && to && to < from) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [toKey],
        message: `La fecha final de ${label} debe ser igual o posterior a la inicial.`
      });
    }
  }
});

export const portfolioPreviewSchema = z.object({
  criteria: portfolioCriteriaSchema,
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();

export const createSegmentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(''),
  criteria: portfolioCriteriaSchema
}).strict();

export const updateSegmentSchema = createSegmentSchema.extend({
  isActive: z.boolean().default(true)
}).strict();

export const targetTypeSchema = z.enum(['TEAM', 'ROUTE', 'CAMPAIGN']);

export const createTargetSchema = z.object({
  targetType: targetTypeSchema,
  code: z.string().trim().toUpperCase().max(60).default(''),
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().max(500).default(''),
  memberIds: z.array(uuid).max(500).default([])
}).strict();

export const updateTargetSchema = createTargetSchema.extend({
  isActive: z.boolean().default(true)
}).strict();

export const createAssignmentJobSchema = z.object({
  segmentId: z.union([uuid, z.literal(''), z.null()]).default(null),
  selectionMode: z.enum(['FILTER', 'SELECTED']),
  criteria: portfolioCriteriaSchema.optional(),
  loanIds: z.array(uuid).max(5000).default([]),
  assignmentType: z.enum(['USER', 'TEAM', 'BRANCH', 'ROUTE', 'CAMPAIGN']),
  responsibleUserId: uuid,
  targetId: z.union([uuid, z.literal(''), z.null()]).default(null),
  branchId: z.union([uuid, z.literal(''), z.null()]).default(null),
  startsOn: dateText,
  endsOn: optionalDate,
  reason: reasonText(1000),
  idempotencyKey: z.string().trim().min(12).max(160)
    .regex(/^[A-Za-z0-9._:-]+$/)
}).strict().superRefine((data, context) => {
  if (data.selectionMode === 'SELECTED' && data.loanIds.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['loanIds'],
      message: 'Selecciona al menos un préstamo.'
    });
  }
  if (
    data.selectionMode === 'FILTER'
    && !data.criteria
    && !data.segmentId
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['criteria'],
      message: 'Indica criterios o un segmento guardado.'
    });
  }
  if (data.assignmentType === 'USER' && (data.targetId || data.branchId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetId'],
      message: 'Una asignación individual no utiliza destino adicional.'
    });
  }
  if (data.assignmentType === 'BRANCH' && !data.branchId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchId'],
      message: 'Selecciona la sucursal de destino.'
    });
  }
  if (
    !['USER', 'BRANCH'].includes(data.assignmentType)
    && !data.targetId
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetId'],
      message: 'Selecciona el equipo, sucursal, ruta o campaña.'
    });
  }
  if (data.assignmentType !== 'BRANCH' && data.branchId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchId'],
      message: 'Este tipo de asignación no utiliza sucursal.'
    });
  }
  if (data.endsOn && data.endsOn < data.startsOn) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endsOn'],
      message: 'La fecha final debe ser igual o posterior a la fecha inicial.'
    });
  }
});

export const listQuerySchema = z.object({
  includeInactive: booleanQueryFlag(false)
}).strict();

export const assignmentHistoryQuerySchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25),
  loanId: z.union([uuid, z.literal('')]).default(''),
  status: z.enum(['', 'SCHEDULED', 'ACTIVE', 'ENDED', 'CANCELED']).default('')
}).strict();

export type PortfolioCriteria = z.infer<typeof portfolioCriteriaSchema>;
export type PortfolioPreviewInput = z.infer<typeof portfolioPreviewSchema>;
export type AssignmentJobInput = z.infer<typeof createAssignmentJobSchema>;
