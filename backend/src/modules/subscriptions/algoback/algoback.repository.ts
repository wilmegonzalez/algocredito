import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { repository } from '../../../core/database/repository.js';
import { AlgoBackError } from './algoback.errors.js';
import { minimalResultSchema } from './algoback.schemas.js';
import { MONEY_COMMANDS, type AlgoBackCommand, type MinimalResult, type OperationRow, type OperationStatus } from './algoback.types.js';
import { subscriptionBillingMode } from '../plan-catalog.contract.js';

export const algobackRepository = {
  withTenant: repository.withTenant.bind(repository),
  async withOperationLock<T>(tenantId: string, operationId: string, work: () => Promise<T>): Promise<T> {
    const client = await repository.connect();
    const key = `algoback:${tenantId}:${operationId}`;
    let locked = false;
    let broken = false;
    try {
      const result = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1, 106)) AS locked', [key]
      );
      locked = result.rows[0]?.locked === true;
      if (!locked) throw new AlgoBackError('CONTRACT', 'ALGOBACK_OPERATION_IN_PROGRESS');
      // Session lock, no open SQL transaction during HTTP. Crash releases lock.
      return await work();
    } finally {
      if (locked) {
        try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 106))', [key]); }
        catch { broken = true; }
      }
      client.release(broken);
    }
  }
};

export async function subscriptionTarget(client: PoolClient, tenantId: string, linkId: string) {
  const result = await client.query<{ algoback_subscription_id: string; requested_plan: string | null }>(
    `SELECT link.algoback_subscription_id, link.requested_plan FROM algoback_subscription_links link
     JOIN subscriptions s ON s.tenant_id = link.tenant_id AND s.id = link.subscription_id
     WHERE link.tenant_id = $1 AND link.id = $2 AND s.billing_authority = 'ALGOBACK'
     FOR UPDATE OF s`, [tenantId, linkId]
  );
  const target = result.rows[0]?.algoback_subscription_id;
  if (!target) throw new AlgoBackError('CONTRACT', 'ALGOBACK_LINK_NOT_FOUND');
  if (subscriptionBillingMode(result.rows[0]!.requested_plan) === 'INTERNAL') {
    throw new AlgoBackError('CONTRACT', 'ALGOBACK_PLAN_ADMIN_ONLY');
  }
  return Number(target);
}

export async function prepareOperation(client: PoolClient, input: {
  id: string; tenantId: string; command: AlgoBackCommand; fingerprint: string;
  correlationId: string; tenantLinkId?: string; subscriptionLinkId?: string;
}): Promise<OperationRow> {
  const key = MONEY_COMMANDS.includes(input.command) ? randomUUID() : null;
  const inserted = await client.query(
    `INSERT INTO algoback_operations
     (id, tenant_id, command, fingerprint, idempotency_key, correlation_id,
      tenant_link_id, subscription_link_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
    [input.id, input.tenantId, input.command, input.fingerprint, key,
      input.correlationId, input.tenantLinkId ?? null, input.subscriptionLinkId ?? null]
  );
  const row = await getOperation(client, input.tenantId, input.id);
  if (!row || row.fingerprint !== input.fingerprint || row.command !== input.command) {
    throw new AlgoBackError('CONTRACT', 'ALGOBACK_FINGERPRINT_MISMATCH');
  }
  if (inserted.rowCount) await auditOperation(client, row, 'PENDING');
  return row;
}

async function auditOperation(client: PoolClient, row: OperationRow, status: OperationStatus) {
  // System event, not an impersonated owner. Whitelist metadata; no payloads.
  await client.query(
    `INSERT INTO audit_logs (tenant_id, action, entity_type, entity_id, request_id, metadata)
     VALUES ($1, 'ALGOBACK_OPERATION', 'algoback_operation', $2, $3, $4::jsonb)`,
    [row.tenant_id, row.id, row.correlation_id, JSON.stringify({ command: row.command, status })]
  );
}

export async function getOperation(client: PoolClient, tenantId: string, id: string): Promise<OperationRow | null> {
  const result = await client.query<OperationRow>(
    'SELECT * FROM algoback_operations WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, id]
  );
  return result.rows[0] ?? null;
}

export async function claimOperation(client: PoolClient, row: OperationRow): Promise<boolean> {
  if (row.status === 'IN_FLIGHT') {
    // Caller holds the session advisory lock; previous owner has disappeared.
    if (!row.idempotency_key) {
      await finishOperation(client, row, 'RECONCILIATION_REQUIRED', {}, 'ALGOBACK_UNCERTAIN');
      return false;
    }
  } else if (!['PENDING', 'FAILED_RETRYABLE'].includes(row.status)
      && !(row.status === 'RECONCILIATION_REQUIRED' && row.idempotency_key)) {
    throw new AlgoBackError('CONTRACT', 'ALGOBACK_OPERATION_BLOCKED');
  }
  const result = await client.query(
    `UPDATE algoback_operations SET status='IN_FLIGHT', started_at=CURRENT_TIMESTAMP,
     finished_at=NULL, next_retry_at=NULL
     WHERE tenant_id=$1 AND id=$2 AND (next_retry_at IS NULL OR next_retry_at <= CURRENT_TIMESTAMP)
     RETURNING id`, [row.tenant_id, row.id]
  );
  if (!result.rowCount) throw new AlgoBackError('CONTRACT', 'ALGOBACK_RETRY_NOT_DUE');
  await auditOperation(client, row, 'IN_FLIGHT');
  return true;
}

export async function recordAttempt(client: PoolClient, tenantId: string, id: string) {
  const result = await client.query(
    `UPDATE algoback_operations SET attempts=attempts+1
     WHERE tenant_id=$1 AND id=$2 AND status='IN_FLIGHT' RETURNING id`, [tenantId, id]
  );
  if (!result.rowCount) throw new AlgoBackError('CONTRACT', 'ALGOBACK_OPERATION_BLOCKED');
}

export async function finishOperation(client: PoolClient, row: OperationRow, status: OperationStatus,
  result: MinimalResult = {}, code: string | null = null, httpStatus: number | null = null,
  retryAfterMs = 0): Promise<void> {
  const safe = minimalResultSchema.safeParse(result);
  if (!safe.success) throw new AlgoBackError('CONTRACT', 'ALGOBACK_RESULT_INVALID');
  await client.query(
    `UPDATE algoback_operations SET status=$3::varchar, result_tenant_id=$4, result_subscription_id=$5,
       result_payment_id=$6, result_outcome=$7, last_error_code=$8, last_http_status=$9,
       finished_at=CASE WHEN $3::varchar IN ('SUCCEEDED','FAILED_TERMINAL','RECONCILIATION_REQUIRED')
         THEN CURRENT_TIMESTAMP ELSE NULL END,
       next_retry_at=CASE WHEN $3::varchar = 'FAILED_RETRYABLE'
         THEN CURRENT_TIMESTAMP + $10::double precision * interval '1 millisecond' ELSE NULL END
     WHERE tenant_id=$1 AND id=$2`,
    [row.tenant_id, row.id, status, safe.data.tenantId ?? null, safe.data.subscriptionId ?? null,
      safe.data.paymentId ?? null, safe.data.outcome ?? null, code, httpStatus, retryAfterMs]
  );
  await auditOperation(client, row, status);
}
