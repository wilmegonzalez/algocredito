import { z } from 'zod';
import { reasonText } from '../../shared/http/request-helpers.js';
import { createCancellationRecoverySchema } from './cancellation-recovery.contract.js';
export { cancellationRecoveryEvidenceSchema } from './cancellation-recovery.contract.js';

export const tenantIdSchema = z.string().uuid();
export const operationalComponentSchema = z.enum([
  'api', 'database', 'scanner', 'storage', 'internal-services', 'jobs', 'backup', 'release'
]);
export const listTenantsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  search: z.string().trim().max(140).default(''),
  status: z.enum(['ACTIVE','SUSPENDED','EXPIRED','INACTIVE']).optional(),
  plan: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/).optional(),
  trial: z.enum(['ACTIVE','EXPIRED','NONE']).optional(),
  subscription: z.enum(['TRIALING','ACTIVE','PAST_DUE','CANCELED','NONE']).optional()
}).strict();
export type ListTenantsInput = z.infer<typeof listTenantsSchema>;

const reason = reasonText(500);
export const reasonSchema = z.object({ reason }).strict();
export const extensionSchema = z.object({
  days: z.coerce.number().int().min(1).max(365),
  reason
}).strict();
export const changePlanSchema = z.object({
  planCode: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,39}$/),
  reason
}).strict();
export const linkAlgoBackSubscriptionSchema = z.object({
  externalSubscriptionId: z.number().int().positive().safe(),
  reason
}).strict();

export const cancellationRecoverySchema=createCancellationRecoverySchema(reason);
export type CancellationRecoveryInput=z.infer<typeof cancellationRecoverySchema>;
