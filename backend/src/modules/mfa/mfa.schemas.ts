import { sensitiveReasonText } from '../../shared/http/request-helpers.js';
import { z } from 'zod';
import {
  passwordSchema,
  publicJwkSchema
} from '../auth/auth-flow.service.js';

export const mfaCodeSchema = z.string().trim().regex(/^\d{6}$/, {
  message: 'Introduce un código de seis dígitos.'
});

export const preauthSetupSchema = z.object({
  preAuthToken: z.string().min(1),
  dpopPublicJwk: publicJwkSchema
}).strict();

export const preauthVerifySchema = z.object({
  preAuthToken: z.string().min(1),
  code: z.string().trim().min(6).max(32),
  recoveryCode: z.boolean().default(false),
  dpopPublicJwk: publicJwkSchema
}).strict();

export const startEnrollmentSchema = z.object({
  currentPassword: z.string().min(1).max(72)
}).strict();

export const confirmEnrollmentSchema = z.object({
  code: mfaCodeSchema
}).strict();

export const sensitiveMfaActionSchema = z.object({
  currentPassword: z.string().min(1).max(72),
  code: mfaCodeSchema
}).strict();

export const mfaPolicySchema = z.object({
  requireMfaForAllUsers: z.boolean(),
  currentPassword: z.string().min(1).max(72),
  code: mfaCodeSchema.optional()
}).strict();

export const resetMfaSchema = z.object({
  reason: sensitiveReasonText(500),
  currentPassword: passwordSchema.or(z.string().min(1).max(72)),
  code: mfaCodeSchema.optional()
}).strict();
