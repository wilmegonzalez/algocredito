import { z } from 'zod';
import { parseIsoDate } from '../../shared/date-time.js';

const optionalIsoDate = z.string().trim().optional().transform((value, context) => {
  if (!value) return undefined;
  try {
    return parseIsoDate(value);
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'La fecha debe usar el formato YYYY-MM-DD.'
    });
    return z.NEVER;
  }
});

export const amortizationQuerySchema = z.object({
  view: z.enum(['ORIGINAL', 'CURRENT', 'EXECUTION']).catch('EXECUTION'),
  status: z.enum([
    '',
    'PENDING',
    'UPCOMING',
    'DUE_TODAY',
    'PAID',
    'PARTIAL',
    'OVERDUE',
    'RESTRUCTURED',
    'REVERSED',
    'CANCELED'
  ]).catch(''),
  from: optionalIsoDate,
  to: optionalIsoDate
}).superRefine((value, context) => {
  if (value.from && value.to && value.from > value.to) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['to'],
      message: 'La fecha final no puede ser anterior a la fecha inicial.'
    });
  }
});

export type AmortizationQuery = z.infer<typeof amortizationQuerySchema>;
