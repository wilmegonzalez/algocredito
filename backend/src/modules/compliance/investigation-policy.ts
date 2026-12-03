import { z } from 'zod';

export const investigationPolicyCode = 'C5-INVESTIGATION-PROCEDURE';
export const investigationDecision = z.enum(['ESCALATE','DISMISS','CLOSE','REOPEN']);
export const investigationSeverity = z.string().regex(/^[A-Z0-9_-]{1,40}$/);

export const investigationProcedure = z.object({
  schema: z.literal('investigation-procedure-v1'),
  actions: z.array(investigationDecision).max(4).refine(actions => new Set(actions).size === actions.length),
  severities: z.record(investigationSeverity,z.string().trim().min(1).max(100))
    .refine(levels => Object.keys(levels).length <= 32),
  allowDeadline: z.boolean()
}).strict();
