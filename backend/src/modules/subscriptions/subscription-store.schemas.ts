import { z } from 'zod';

export const storePlatformSchema = z.enum(['APP_STORE', 'GOOGLE_PLAY']);

export const createPurchaseIntentSchema = z.object({
  productId: z.string().trim().min(3).max(180),
  platform: storePlatformSchema
});

export const verifyPurchaseSchema = z.object({
  intentId: z.string().guid('Invalid uuid').optional().nullable(),
  platform: storePlatformSchema,
  productId: z.string().trim().min(3).max(180),
  verificationData: z.string().trim().min(16).max(80_000),
  transactionId: z.string().trim().min(1).max(220).optional().nullable(),
  source: z.enum(['PURCHASE', 'RESTORE'])
});

export const appleNotificationSchema = z.object({
  signedPayload: z.string().trim().min(16).max(95_000)
});

export const googleNotificationSchema = z.object({
  message: z.object({
    data: z.string().trim().min(4).max(80_000),
    messageId: z.string().trim().min(1).max(220)
  }),
  subscription: z.string().trim().max(500).optional()
});
