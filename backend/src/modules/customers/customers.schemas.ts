export {
  clientDocumentLookupSchema,
  clientAssignmentSchema,
  clientPatchSchema,
  clientReviewSchema,
  clientSchema,
  companyClientPatchSchema,
  companyClientSchema
} from '../../shared/http/request-helpers.js';

import { z } from 'zod';
import { reasonText,
  sensitiveReasonText } from '../../shared/http/request-helpers.js';

export const clientReopenSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const clientArchiveSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const clientDestructiveActionSchema = z.object({
  reason: sensitiveReasonText(1000),
  currentPassword: z.string().min(1).max(72),
  confirmation: z.string().trim().max(40)
}).strict();
