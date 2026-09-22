import { z } from 'zod';

export const globalSearchSchema = z.object({
  q: z.string().trim().min(2).max(120),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(5)
});
