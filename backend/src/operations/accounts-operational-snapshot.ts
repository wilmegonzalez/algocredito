/** Read-only operational observations. Never executes or repairs financial work. */
import { mkdir, rename, writeFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { unlinkSync, lstatSync, readFileSync } from 'node:fs';
import { config } from '../core/config/environment.js';
import { pool, withTenant } from '../core/database/database.js';
import { databaseConnectionHealth } from '../core/database/connection.js';
import { runWithBranchContext } from '../core/database/branch-request-context.js';
import { depositsReconciliation } from '../modules/accounts/account-deposit-reconciliation.js';
import { startWorkerLoop, workerLoopsHealth } from '../shared/worker-lifecycle.js';

export interface BusinessObservation { checkedAt: string; pendingDebits: number; interestBacklog: number; technicalAlerts: number; reconciliationFailed: boolean }
const ALL = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };

/** No values/IDs enter the signal. Canonical reconciliation is reused under READ ONLY. */
export async function observeAccountOperations(tenantId: string): Promise<BusinessObservation> {
  return runWithBranchContext(ALL, () => withTenant(tenantId, async client => {
    const counts = (await client.query(`SELECT
      (SELECT count(*)::int FROM customer_account_autodebit_executions x
       JOIN customer_account_autodebit_settings s ON s.tenant_id=x.tenant_id
       JOIN organizations o ON o.id=x.tenant_id
       JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
       WHERE x.tenant_id=$1 AND s.enabled AND m.status='ACTIVE' AND x.status IN ('SCHEDULED','RETRY_PENDING')
        AND x.next_attempt_at < now()-interval '15 minutes'
        AND (now() AT TIME ZONE o.timezone)::time >= s.window_start
        AND (now() AT TIME ZONE o.timezone)::time < s.window_end) AS "pendingDebits",
      (SELECT count(*)::int FROM customer_account_autodebit_alerts WHERE tenant_id=$1
       AND status<>'RESOLVED' AND category='TECHNICAL') AS "technicalAlerts",
      (SELECT count(*)::int FROM customer_accounts a WHERE a.tenant_id=$1 AND a.status<>'CLOSED' AND a.activated_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM account_product_interest_terms t WHERE t.tenant_id=a.tenant_id AND t.product_id=a.product_id
        AND t.status='APPROVED' AND t.remunerated AND t.effective_from < account_interest_today_173($1))
       AND (customer_account_interest_accrual_cursor_173(a.tenant_id,a.id) < date_trunc('month',account_interest_today_173($1))::date
        OR EXISTS (SELECT 1 FROM customer_account_interest_accruals x WHERE x.tenant_id=a.tenant_id AND x.account_id=a.id AND x.status='ACCRUED'
          AND customer_account_interest_period_end_173(a.tenant_id,a.product_id,
           coalesce((SELECT max(p.period_end)+1 FROM customer_account_interest_postings p WHERE p.tenant_id=a.tenant_id AND p.account_id=a.id),
                    (SELECT min(y.period_start) FROM customer_account_interest_accruals y WHERE y.tenant_id=a.tenant_id AND y.account_id=a.id))) < account_interest_today_173($1)))) AS "interestBacklog"`, [tenantId])).rows[0];
    const r = await depositsReconciliation(client, tenantId);
    const reconciliationFailed = r.lines.some(line => line.status === 'DIFFERENCE') ||
      r.unlinkedDeposits + r.unlinkedWithdrawals + r.unlinkedReversals + r.unlinkedTransfers + r.unlinkedLoanPayments > 0 ||
      !!r.interest && (r.interest.byCurrency.some(line => line.status === 'DIFFERENCE') || r.interest.incompletePostings > 0 || r.interest.accrualsWithLaterChanges > 0);
    return { checkedAt: new Date().toISOString(), pendingDebits: counts.pendingDebits,
      interestBacklog: counts.interestBacklog, technicalAlerts: counts.technicalAlerts, reconciliationFailed: !!reconciliationFailed };
  }, { readOnlySnapshot: true }));
}

export async function writeOperationalSnapshot(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally { await unlink(temporary).catch(() => {}); }
}

export function startOperationalSnapshot() {
  if (!config.OPERATIONAL_SNAPSHOT_PATH) return async () => {};
  const path = config.OPERATIONAL_SNAPSHOT_PATH;
  // A restored/previous process signal cannot certify this new process.
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 65536) throw new Error('OPERATIONAL_SNAPSHOT_INVALID');
    const previous = JSON.parse(readFileSync(path, 'utf8'));
    if (previous.format !== 1 || !Array.isArray(previous.workers) || typeof previous.capturedAt !== 'string')
      throw new Error('OPERATIONAL_SNAPSHOT_INVALID');
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('OPERATIONAL_SNAPSHOT_INVALID');
  }
  const observed = new Map<string, BusinessObservation>();
  let cursor = 0;
  const loop = startWorkerLoop({ name: 'operational-snapshot', intervalMs: 60000, run: async () => {
    let collectionError = false;
    let total = 0;
    try {
      const tenants = (await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY id')).rows;
      total = tenants.length;
      const present = new Set(tenants.map(t => t.id));
      for (const key of observed.keys()) if (!present.has(key)) observed.delete(key);
      for (let i = 0; i < Math.min(20, total); i++) {
        const tenant = tenants[(cursor + i) % total]!;
        try { observed.set(tenant.id, await observeAccountOperations(tenant.id)); }
        catch { observed.delete(tenant.id); collectionError = true; }
      }
      cursor = total ? (cursor + Math.min(20, total)) % total : 0;
    } catch { collectionError = true; }
    const values = [...observed.values()];
    const business = { collectionError, totalTenants: total, checkedTenants: observed.size,
      oldestCheckAt: values.map(x => x.checkedAt).sort()[0] ?? null,
      pendingDebits: values.reduce((n,x) => n+x.pendingDebits,0), interestBacklog: values.reduce((n,x) => n+x.interestBacklog,0),
      technicalAlerts: values.reduce((n,x) => n+x.technicalAlerts,0), reconciliationFailures: values.filter(x => x.reconciliationFailed).length };
    const health = databaseConnectionHealth();
    await writeOperationalSnapshot(path, { format: 1, capturedAt: new Date().toISOString(), expectedSchema: config.EXPECTED_SCHEMA_VERSION,
      workers: workerLoopsHealth().filter(w => ['account-operations-expiry','account-autodebit','account-interest','alert-monitor'].includes(w.name)),
      pool: { max: config.DB_POOL_MAX, waiting: health.waitingRequests, connections: health.totalConnections, admissionQueued: health.admission.queued }, business });
  } });
  return () => loop.stop();
}
