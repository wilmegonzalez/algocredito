import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashOfficersRepository = repository;

export async function assignments(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    officerUserId?: string;
  }
) {
  const result = await client.query(
    `SELECT
       assignment.id,
       assignment.branch_id AS "branchId",
       branch.name AS "branchName",
       assignment.vault_id AS "vaultId",
       vault.currency,
       custody.status AS "custodyStatus",
       assignment.officer_user_id AS "officerUserId",
       officer.name AS "officerName",
       assignment.status,
       assignment.dual_profile_exception AS "dualProfileException",
       assignment.reason,
       assignment.effective_from::text AS "effectiveFrom",
       assignment.effective_until::text AS "effectiveUntil",
       assignment.assigned_by AS "assignedByUserId",
       assigner.name AS "assignedBy",
       assignment.assigned_at AS "assignedAt",
       assignment.disabled_by AS "disabledByUserId",
       disabler.name AS "disabledBy",
       assignment.disabled_at AS "disabledAt",
       assignment.disabled_reason AS "disabledReason"
     FROM cash_officer_assignments AS assignment
     JOIN branches AS branch
       ON branch.tenant_id = assignment.tenant_id AND branch.id = assignment.branch_id
     JOIN cash_branch_vaults AS vault
       ON vault.tenant_id = assignment.tenant_id AND vault.id = assignment.vault_id
     JOIN users AS officer ON officer.id = assignment.officer_user_id
     JOIN users AS assigner ON assigner.id = assignment.assigned_by
     LEFT JOIN users AS disabler ON disabler.id = assignment.disabled_by
     LEFT JOIN LATERAL (
       SELECT c.status FROM cash_officer_custodies c
        WHERE c.tenant_id=assignment.tenant_id AND c.vault_id=assignment.vault_id
          AND c.officer_user_id=assignment.officer_user_id
          AND c.status NOT IN ('CLOSED','CANCELLED')
        ORDER BY c.opened_at DESC LIMIT 1
     ) custody ON true
     WHERE assignment.tenant_id = $1
       AND ($2::uuid IS NULL OR assignment.branch_id = $2)
       AND ($3::varchar IS NULL OR assignment.status = $3)
       AND ($4::uuid IS NULL OR assignment.officer_user_id = $4)
     ORDER BY assignment.status = 'ACTIVE' DESC, branch.name, officer.name`,
    [input.tenantId, input.branchId, input.status ?? null, input.officerUserId ?? null]
  );
  return result.rows;
}

export async function assignmentById(
  client: PoolClient,
  tenantId: string,
  assignmentId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT assignment.*
     FROM cash_officer_assignments AS assignment
     WHERE assignment.tenant_id = $1 AND assignment.id = $2
     ${lock ? 'FOR UPDATE OF assignment' : ''}`,
    [tenantId, assignmentId]
  );
  return result.rows[0];
}

export async function activeAssignmentForOfficer(
  client: PoolClient,
  tenantId: string,
  officerUserId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM cash_officer_assignments
     WHERE tenant_id = $1 AND officer_user_id = $2 AND status = 'ACTIVE'
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, officerUserId]
  );
  return result.rows[0];
}

/**
 * Oficial elegible para administrar esta bóveda: asignación activa y
 * vigente. Nunca se deriva de rol ni de permiso.
 */
export async function activeOfficerForVault(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  operationalDate: string
) {
  const result = await client.query(
    `SELECT officer_user_id AS "officerUserId"
     FROM cash_officer_assignments
     WHERE tenant_id = $1 AND vault_id = $2 AND status = 'ACTIVE'
       AND effective_from <= $3::date
       AND (effective_until IS NULL OR effective_until >= $3::date)`,
    [tenantId, vaultId, operationalDate]
  );
  return result.rows.map((row: any) => row.officerUserId as string);
}

export async function createAssignment(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string;
    officerUserId: string;
    reason: string;
    actorId: string;
    effectiveFrom: string;
    effectiveUntil: string | null;
    dualProfileException?: boolean;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_officer_assignments (
       tenant_id, branch_id, vault_id, officer_user_id, status, reason,
       assigned_by, effective_from, effective_until, dual_profile_exception
     ) VALUES ($1,$2,$3,$4,'ACTIVE',$5,$6,$7,$8,$9)
     RETURNING
       id, branch_id AS "branchId", vault_id AS "vaultId",
       officer_user_id AS "officerUserId", status, reason,
       assigned_by AS "assignedByUserId", assigned_at AS "assignedAt",
       effective_from::text AS "effectiveFrom",
       effective_until::text AS "effectiveUntil"`,
    [
      input.tenantId, input.branchId, input.vaultId, input.officerUserId,
      input.reason, input.actorId, input.effectiveFrom, input.effectiveUntil,
      input.dualProfileException ?? false
    ]
  );
  return result.rows[0];
}

export async function disableAssignment(
  client: PoolClient,
  input: { tenantId: string; assignmentId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_officer_assignments
     SET status = 'INACTIVE', disabled_by = $3, disabled_at = CURRENT_TIMESTAMP,
         disabled_reason = $4
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, branch_id AS "branchId", vault_id AS "vaultId",
       officer_user_id AS "officerUserId", status,
       disabled_by AS "disabledByUserId", disabled_at AS "disabledAt",
       disabled_reason AS "disabledReason"`,
    [input.tenantId, input.assignmentId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function reenableAssignment(
  client: PoolClient,
  input: { tenantId: string; assignmentId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_officer_assignments
     SET status = 'ACTIVE', disabled_by = NULL, disabled_at = NULL,
         disabled_reason = NULL, assigned_by = $3, assigned_at = CURRENT_TIMESTAMP,
         reason = $4
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, branch_id AS "branchId", vault_id AS "vaultId",
       officer_user_id AS "officerUserId", status, reason,
       assigned_by AS "assignedByUserId", assigned_at AS "assignedAt"`,
    [input.tenantId, input.assignmentId, input.actorId, input.reason]
  );
  return result.rows[0];
}

/**
 * Custodia sin cerrar (abierta, enviada, en revisión, aprobada o rechazada
 * pendiente de reapertura) bloquea retirar/trasladar al oficial: solo CLOSED
 * y CANCELLED se consideran resueltas.
 */
export async function pendingCustodyForOfficer(
  client: PoolClient,
  tenantId: string,
  officerUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_officer_custodies
     WHERE tenant_id = $1 AND officer_user_id = $2
       AND status NOT IN ('CLOSED', 'CANCELLED')`,
    [tenantId, officerUserId]
  );
  return result.rows[0].count;
}

export async function pendingDeliveriesForOfficer(
  client: PoolClient,
  tenantId: string,
  officerUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_fund_deliveries
     WHERE tenant_id = $1
       AND officer_user_id = $2
       AND status = 'PENDING_CONFIRMATION'`,
    [tenantId, officerUserId]
  );
  return result.rows[0].count;
}

export async function unresolvedDifferencesForOfficer(
  client: PoolClient,
  tenantId: string,
  officerUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_reconciliation_differences
     WHERE tenant_id = $1
       AND responsible_user_id = $2
       AND status IN ('PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED',
                      'APPROVED', 'ESCALATED', 'PENDING')`,
    [tenantId, officerUserId]
  );
  return result.rows[0].count;
}
