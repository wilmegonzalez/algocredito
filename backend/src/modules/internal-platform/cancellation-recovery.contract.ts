import { z } from 'zod';

// Pure contract: the operational client must not import configuration or a DB pool.
export const cancellationRecoveryEvidenceSchema = z.object({
  reference: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  confirmedAt: z.string().datetime({ offset: true })
}).strict();

export function createCancellationRecoverySchema(reason: z.ZodString) {
  return z.discriminatedUnion('stage', [
    z.object({ stage:z.literal('PROPOSE'), operationId:z.string().uuid(),
      externalSubscriptionId:z.number().int().positive().safe(),
      evidence:cancellationRecoveryEvidenceSchema, reason }).strict(),
    z.object({ stage:z.literal('APPROVE'), proposalId:z.string().uuid(), reason }).strict()
  ]);
}
