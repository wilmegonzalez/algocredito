import type { PoolClient } from 'pg';
import { dateInTimeZone } from '../../shared/date-time.js';
import { withCommercialNumber } from '../numbering/numbering.engine.js';
/** Same financial INSERT callback and existing operational-day shared guard. */
export async function withReceiptNumber<T>(client: PoolClient, tenantId: string, issuedAt: Date,
  timezone: string, operationalDate: string, insert: (number: string) => Promise<T>) {
  await client.query('SELECT operational_day_lock_149($1, $2::date)', [tenantId, operationalDate]);
  const allocated = await withCommercialNumber(client, tenantId, 'RECEIPTS', dateInTimeZone(issuedAt, timezone), insert);
  return { receiptNumber: allocated.number, result: allocated.result };
}
