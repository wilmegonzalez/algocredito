import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

/** Acceso a datos de Cumplimiento (197): bitácora de 10 años y acceso confidencial. */
export const complianceRepository = repository;

export interface ComplianceEvent {
  action: string;
  entityType: string;
  entityId?: string | null;
  detail?: Record<string, unknown>;
  recordClass?: 'COMPLIANCE_GOVERNANCE' | 'COMPLIANCE_EVIDENCE' | 'COMPLIANCE_AUDIT';
  confidential?: boolean;
}

export async function recordComplianceEvent(db: PoolClient, tenantId: string, actorId: string | null, event: ComplianceEvent) {
  await db.query(
    `INSERT INTO compliance_audit_events (tenant_id, seq, actor_id, action, entity_type, entity_id, detail, record_class, confidential, prev_hash, hash)
     VALUES ($1, 1, $2, $3, $4, $5, $6::jsonb, $7, $8, repeat('0', 64), repeat('0', 64))`,
    [tenantId, actorId, event.action, event.entityType, event.entityId ?? null, JSON.stringify(event.detail ?? {}),
      event.recordClass ?? 'COMPLIANCE_GOVERNANCE', event.confidential ?? false]
  );
}

export interface ConfidentialAccess {
  hasAccess: boolean;
  designationRole: 'PRINCIPAL' | 'ALTERNATE' | null;
}

export async function confidentialAccess(db: PoolClient, tenantId: string, userId: string): Promise<ConfidentialAccess> {
  const row = (await db.query<{ hasAccess: boolean; designationRole: ConfidentialAccess['designationRole'] }>(
    `SELECT compliance_confidential_actor_197($1, $2) AS "hasAccess",
            (SELECT designation_role FROM compliance_officer_designations
              WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE' LIMIT 1) AS "designationRole"`,
    [tenantId, userId])).rows[0]!;
  return { hasAccess: row.hasAccess, designationRole: row.hasAccess ? row.designationRole : null };
}

