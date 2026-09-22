import { z } from 'zod';

export const registerPushDeviceSchema = z.object({
  token: z.string().trim().min(20).max(4096),
  platform: z.enum(['ANDROID', 'IOS'])
}).strict();

export const unregisterPushDeviceSchema = z.object({
  token: z.string().trim().min(20).max(4096)
}).strict();
