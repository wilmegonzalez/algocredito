import { z } from 'zod';

const decimal = z.string().trim().regex(/^\d{1,6}(\.\d{1,4})?$/);
/** Política institucional K4 (C1 versionada, aprobada por otra persona). Todos los valores los define la institución. */
export const BUSINESS_LENDING_POLICY_CODE = 'K4-BUSINESS-LENDING';
export const businessLendingPolicySchema = z.object({
  schema: z.literal('business-lending-v1'),
  requiredActs: z.array(z.enum(['LOAN_REQUEST', 'CONTRACT_SIGN', 'GUARANTEE_GRANT'])).min(1).max(3)
    .refine((a) => new Set(a).size === a.length, 'Un acto aparece dos veces.'),
  requiredDocumentCategories: z.array(z.enum(['INCORPORATION', 'BYLAWS', 'COMMERCIAL_REGISTRY', 'TAX_REGISTRATION',
    'MINUTES', 'POWER_OF_ATTORNEY', 'OTHER'])).max(7).refine((a) => new Set(a).size === a.length, 'Una categoría aparece dos veces.'),
  requireStructuredLimits: z.boolean(),
  allowPartialScreeningCoverage: z.boolean(),
  // K4-B: apagado por omisión. Solo una versión aprobada con true habilita préstamos y avales de empresa.
  companyLendingEnabled: z.boolean().default(false),
  financialStatements: z.object({
    minimumPeriods: z.number().int().min(1).max(10),
    maximumAgeMonths: z.number().int().min(1).max(60),
    auditedRequired: z.boolean()
  }).strict(),
  indicators: z.object({
    minimumDscr: decimal.nullable(),
    maximumDebtToEquity: decimal.nullable(),
    minimumCurrentRatio: decimal.nullable()
  }).strict()
}).strict();
export type BusinessLendingPolicy = z.infer<typeof businessLendingPolicySchema>;

