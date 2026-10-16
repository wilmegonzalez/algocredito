import type { PoolClient } from 'pg';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
/** Commercial reference only; UUIDs, loan calculations and history are unchanged. */
export async function nextLoanNumber(client: PoolClient, tenantId: string, at?: Date): Promise<string> {
  const org = await client.query<{ date: string }>(
    `SELECT to_char(timezone(timezone, COALESCE($2::timestamptz, CURRENT_TIMESTAMP)), 'YYYY-MM-DD') AS date FROM organizations WHERE id=$1`, [tenantId, at ?? null]);
  const date = org.rows[0]?.date;
  if (!date) throw new Error('No se pudo resolver la fecha de la empresa.');
  return allocateCommercialNumber(client, tenantId, 'LOANS', date);
}
