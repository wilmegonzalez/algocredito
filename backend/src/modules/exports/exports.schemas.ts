import { z } from 'zod';

const emptyToUndefined = (value: unknown) => (
  typeof value === 'string' && value.trim() === '' ? undefined : value
);

export const exportRequestSchema = z.object({
  code: z.string().trim().max(60).regex(/^[A-Z_]+$/),
  format: z.enum(['csv']).default('csv'),
  branchId: z.preprocess(emptyToUndefined, z.string().guid('Invalid uuid').optional())
}).strict();
