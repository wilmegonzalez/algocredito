import { z } from 'zod';

export const globalSearchSchema = z.object({
  q: z.string().trim().min(2).max(120),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(10_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(20).default(5)
});
