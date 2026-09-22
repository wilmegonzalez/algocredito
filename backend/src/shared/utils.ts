import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { currentRequestContext } from '../core/http/request-context.js';
import { currentBranchContext } from '../core/database/branch-request-context.js';
import { enqueueNotificationFromAudit } from '../modules/notifications/audit-notification.bridge.js';

export const slugify = (value: string): string =>
  `${value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${randomBytes(6).toString('hex')}`;

export const referenceNumber = (prefix: string): string =>
  `${prefix}-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`;

export async function audit(
  client: pg.PoolClient,
  tenantId: string,
  userId: string,
  action: string,
  entityType: string,
  entityId: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const context = currentRequestContext();
  const auditMetadata = context?.clientType
    ? { ...metadata, clientType: context.clientType }
    : metadata;
  const branchContext = currentBranchContext();
  let branchCandidate = [
    metadata.collectionBranchId,
    metadata.newBranchId,
    metadata.servicingBranchId,
    metadata.originBranchId,
    metadata.branchId,
    entityType === 'branch' ? entityId : null,
    branchContext?.branchId
  ].find((value) => (
    typeof value === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      .test(value)
  )) as string | undefined;
  if (!branchCandidate && entityType === 'client') {
    const result = await client.query(
      `SELECT servicing_branch_id AS "branchId"
       FROM clients
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, entityId]
    );
    branchCandidate = result.rows[0]?.branchId;
  } else if (!branchCandidate && entityType === 'loan') {
    const result = await client.query(
      `SELECT servicing_branch_id AS "branchId"
       FROM loans
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, entityId]
    );
    branchCandidate = result.rows[0]?.branchId;
  } else if (!branchCandidate && entityType === 'payment') {
    const result = await client.query(
      `SELECT collection_branch_id AS "branchId"
       FROM payments
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, entityId]
    );
    branchCandidate = result.rows[0]?.branchId;
  }
  const inserted = await client.query(
    `INSERT INTO audit_logs
      (tenant_id, user_id, action, entity_type, entity_id, metadata,
       request_id, ip_address, user_agent, branch_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, '')::inet, $9, $10::uuid)
     RETURNING id`,
    [
      tenantId, userId, action, entityType, entityId, auditMetadata,
      context?.requestId ?? null,
      context?.ipAddress?.replace(/^::ffff:/, '') ?? null,
      context?.userAgent?.slice(0, 500) ?? null,
      branchCandidate ?? null
    ]
  );
  await enqueueNotificationFromAudit(
    client,
    inserted.rows[0].id,
    tenantId,
    userId,
    action,
    entityType,
    entityId,
    metadata
  );
}
