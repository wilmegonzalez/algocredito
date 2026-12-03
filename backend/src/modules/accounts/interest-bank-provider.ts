import type { PoolClient } from 'pg';

export const simulatedResults = ['PROCESSING','UNCERTAIN','CONFIRMED','REJECTED','REVERSED'] as const;
type Result = typeof simulatedResults[number];

export interface BankInterestAdapter {
  readonly channel: string;
  observe(input: { tenantId: string; orderId: string; eventId: string; actorId: string; result: Result }): Promise<string>;
}

/** The synthetic ledger is the provider boundary. It contains no bank connector. */
export function simulatedBankAdapter(db: PoolClient): BankInterestAdapter {
  return {
    channel: 'SIMULATED',
    async observe({ tenantId,orderId,eventId,actorId,result }) {
      const reply = await db.query<{ id: string }>(
        'SELECT public.interest_bank_simulate_227($1,$2,$3,$4,$5) AS id',[tenantId,orderId,eventId,actorId,result]);
      return reply.rows[0]!.id;
    }
  };
}
