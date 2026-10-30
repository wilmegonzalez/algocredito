import { z } from 'zod';
import { publicJwkSchema, deviceNameSchema } from '../auth/auth-flow.service.js';
const encoded = z.string().min(1).max(32768).regex(/^[A-Za-z0-9_-]+$/);
const base = { id: encoded.max(2048), rawId: encoded.max(2048), type: z.literal('public-key'),
  clientExtensionResults: z.record(z.string(), z.unknown()), authenticatorAttachment: z.enum(['platform','cross-platform']).optional() };
export const registrationResponseSchema = z.object({ ...base,
  response: z.object({ clientDataJSON: encoded, attestationObject: encoded,
    transports: z.array(z.enum(['ble','cable','hybrid','internal','nfc','smart-card','usb'])).max(10).optional(),
    publicKeyAlgorithm: z.number().refine(Number.isInteger, 'Expected integer, received float').optional(), publicKey: encoded.optional(), authenticatorData: encoded.optional() })
}).refine((response) => response.id === response.rawId, { message: 'Identificador de credencial inconsistente.' });
export const authenticationResponseSchema = z.object({ ...base,
  response: z.object({ clientDataJSON: encoded, authenticatorData: encoded, signature: encoded,
    userHandle: encoded.max(128) })
}).refine((response) => response.id === response.rawId, { message: 'Identificador de credencial inconsistente.' });
export const anonymousOptionsSchema = z.object({ dpopPublicJwk: publicJwkSchema, deviceName: deviceNameSchema });
export const loginVerifySchema = anonymousOptionsSchema.extend({ challengeId: z.string().guid('Invalid uuid'), response: authenticationResponseSchema });
export const registerVerifySchema = z.object({ challengeId: z.string().guid('Invalid uuid'), response: registrationResponseSchema,
  name: z.string().trim().min(1).max(80) });
export const stepUpVerifySchema = z.object({ challengeId: z.string().guid('Invalid uuid'), response: authenticationResponseSchema });
export const passwordStepUpSchema = z.object({ password: z.string().min(1).max(72), code: z.string().regex(/^\d{6}$/) });
export const renameSchema = z.object({ name: z.string().trim().min(1).max(80) });
