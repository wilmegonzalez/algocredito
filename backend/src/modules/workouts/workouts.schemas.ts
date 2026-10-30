import { z } from 'zod';
import {
  dateText,
  money,
  uuid,
  reasonText,
  sensitiveReasonText
} from '../../shared/http/request-helpers.js';

export const workoutRequestSchema = z.object({
  workoutType: z.enum(['RESTRUCTURING', 'REFINANCING']),
  productId: uuid.optional().nullable(),
  proposedPrincipal: money,
  annualInterestRate: z.coerce.number().min(0).max(500),
  installmentCount: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(520),
  frequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY']),
  firstPaymentDate: dateText,
  capitalizeOverdue: z.boolean().default(false),
  gracePeriodDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(365).default(0),
  reason: sensitiveReasonText(1000),
  idempotencyKey: uuid
}).strict();

export const workoutReviewSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  reason: reasonText(1000),
  signedDocumentId: z.union([uuid, z.null()]).optional()
}).strict();

export const workoutApplySchema = z.object({
  expectedWorkoutId: uuid
}).strict();
