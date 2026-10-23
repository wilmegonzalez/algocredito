import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import { commercialAccess, fail } from './account-gates.js';

/** Pending requests reserve capacity; rejected/definitively closed accounts release it. */
export async function accountCapacity(client: PoolClient, tenantId: string, commit: 'REQUEST' | 'APPROVE' | null = null) {
  // Resolve the authoritative subscription before acquiring business locks.
  const entitlements = await getEffectiveEntitlements(client, tenantId);
  const access = commercialAccess(entitlements);
  const limit = access.available ? entitlements.limits.clients : 0;
  if (commit) {
    if (!access.available) fail(403, 'ACCOUNTS_MODULE_UNAVAILABLE', 'No hay una suscripción vigente para abrir cuentas.');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,160))', [`account-capacity:${tenantId}`]);
  }
  const used = await companyWideRead(client, async () => (await client.query<{ used: number }>(
    `SELECT count(*)::int AS used FROM customer_accounts WHERE tenant_id=$1 AND status IN ('PENDING_APPROVAL','ACTIVE','SUSPENDED')`,
    [tenantId])).rows[0]!.used);
  const remaining = limit === null ? null : Math.max(0, limit - used);
  if (commit && limit !== null && (commit === 'REQUEST' ? used >= limit : used > limit)) {
    fail(409, 'ACCOUNT_CAPACITY_REACHED', 'Has alcanzado el límite de cuentas de tu plan.');
  }
  return { used, limit, remaining, canRequest: access.available && (limit === null || used < limit) };
}
