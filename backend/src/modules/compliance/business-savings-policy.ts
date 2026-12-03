import { z } from 'zod';
import { COMPANY_DOCUMENT_CATEGORIES } from '../customers/client-company.service.js';

export const BUSINESS_SAVINGS_POLICY_CODE = 'K5-BUSINESS-SAVINGS';
export const businessSavingsPolicy = z.object({
  schema: z.literal('business-savings-v1'),
  preparationEnabled: z.boolean().default(false),
  // K5-B: apagado por omisión. Solo una versión aprobada con true habilita apertura y operaciones empresariales.
  operationsEnabled: z.boolean().default(false),
  requiredDocumentCategories: z.array(z.enum(COMPANY_DOCUMENT_CATEGORIES)),
  allowPartialScreeningCoverage: z.boolean().default(false)
}).strict();
