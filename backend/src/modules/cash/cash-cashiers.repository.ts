import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashCashiersRepository = repository;

export async function assignments(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    cashierUserId?: string;
  }
) {
  const result = await client.query(
    `SELECT
       assignment.id,
       assignment.branch_id AS "branchId",
       branch.name AS "branchName",
       assignment.vault_id AS "vaultId",
       assignment.cash_register_id AS "cashRegisterId",
       register.name AS "cashRegisterName",
       register.code AS "cashRegisterCode",
       register.status AS "cashRegisterStatus",
       assignment.currency,
       assignment.cashier_user_id AS "cashierUserId",
       cashier.name AS "cashierName",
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
       assignment.disabled_reason AS "disabledReason",
       latest_session.id AS "latestSessionId",
       latest_session.status AS "latestSessionStatus",
       latest_session.operational_date::text AS "latestSessionOperationalDate",
       latest_session.opened_at AS "latestSessionOpenedAt",
       latest_session.last_activity_at AS "latestSessionLastActivityAt"
     FROM cash_register_assignments AS assignment
     JOIN branches AS branch
       ON branch.tenant_id = assignment.tenant_id
      AND branch.id = assignment.branch_id
     JOIN cash_registers AS register
       ON register.tenant_id = assignment.tenant_id
      AND register.id = assignment.cash_register_id
     JOIN users AS cashier ON cashier.id = assignment.cashier_user_id
     JOIN users AS assigner ON assigner.id = assignment.assigned_by
     LEFT JOIN users AS disabler ON disabler.id = assignment.disabled_by
     LEFT JOIN LATERAL (
       SELECT session.id, session.status, session.operational_date,
              session.opened_at, session.last_activity_at
       FROM cash_sessions AS session
       WHERE session.tenant_id = assignment.tenant_id
         AND session.cash_register_id = assignment.cash_register_id
       ORDER BY session.opened_at DESC
       LIMIT 1
     ) AS latest_session ON true
     WHERE assignment.tenant_id = $1
       AND ($2::uuid IS NULL OR assignment.branch_id = $2)
       AND ($3::varchar IS NULL OR assignment.status = $3)
       AND ($4::uuid IS NULL OR assignment.cashier_user_id = $4)
     ORDER BY assignment.status = 'ACTIVE' DESC, branch.name, cashier.name`,
    [
      input.tenantId,
      input.branchId,
      input.status ?? null,
      input.cashierUserId ?? null
    ]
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
     FROM cash_register_assignments AS assignment
     WHERE assignment.tenant_id = $1 AND assignment.id = $2
     ${lock ? 'FOR UPDATE OF assignment' : ''}`,
    [tenantId, assignmentId]
  );
  return result.rows[0];
}

export async function activeAssignmentForRegister(
  client: PoolClient,
  tenantId: string,
  cashRegisterId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT *
     FROM cash_register_assignments
     WHERE tenant_id = $1
       AND cash_register_id = $2
       AND status = 'ACTIVE'
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, cashRegisterId]
  );
  return result.rows[0];
}

export async function activeAssignmentForCashier(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT *
     FROM cash_register_assignments
     WHERE tenant_id = $1
       AND cashier_user_id = $2
       AND status = 'ACTIVE'
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, cashierUserId]
  );
  return result.rows[0];
}

/**
 * El cajero elegible para operar una caja es exclusivamente quien tiene una
 * asignación activa y vigente (dentro de su ventana effective_from/
 * effective_until) para esa caja. Nunca se deriva del rol ni de permisos.
 */
export async function assignedCashierForRegister(
  client: PoolClient,
  tenantId: string,
  cashRegisterId: string,
  operationalDate: string
) {
  const result = await client.query(
    `SELECT cashier_user_id AS "cashierUserId"
     FROM cash_register_assignments
     WHERE tenant_id = $1
       AND cash_register_id = $2
       AND status = 'ACTIVE'
       AND effective_from <= $3::date
       AND (effective_until IS NULL OR effective_until >= $3::date)`,
    [tenantId, cashRegisterId, operationalDate]
  );
  return result.rows[0]?.cashierUserId as string | undefined;
}

export async function createAssignment(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string;
    cashRegisterId: string;
    currency: string;
    cashierUserId: string;
    reason: string;
    actorId: string;
    effectiveFrom: string;
    effectiveUntil: string | null;
    dualProfileException?: boolean;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_register_assignments (
       tenant_id, branch_id, vault_id, cash_register_id, currency,
       cashier_user_id, status, reason, assigned_by,
       effective_from, effective_until, dual_profile_exception
     ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,$8,$9,$10,$11)
     RETURNING
       id, branch_id AS "branchId", vault_id AS "vaultId",
       cash_register_id AS "cashRegisterId",
       currency, cashier_user_id AS "cashierUserId", status, reason,
       assigned_by AS "assignedByUserId", assigned_at AS "assignedAt",
       effective_from::text AS "effectiveFrom",
       effective_until::text AS "effectiveUntil"`,
    [
      input.tenantId,
      input.branchId,
      input.vaultId,
      input.cashRegisterId,
      input.currency,
      input.cashierUserId,
      input.reason,
      input.actorId,
      input.effectiveFrom,
      input.effectiveUntil,
      input.dualProfileException ?? false
    ]
  );
  return result.rows[0];
}

/**
 * Estado operativo pendiente que bloquea desactivar, trasladar o cambiar la
 * secuencia de un cajero: entregas sin confirmar y diferencias de cuadre sin
 * resolver. La sesión abierta/pendiente de cuadre se valida aparte con
 * cash.repository.activeRegisterSessions, que ya cubre esos estados.
 */
export async function pendingDeliveriesForCashier(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_fund_deliveries
     WHERE tenant_id = $1
       AND cashier_user_id = $2
       AND status = 'PENDING_CONFIRMATION'`,
    [tenantId, cashierUserId]
  );
  return result.rows[0].count;
}

export async function unresolvedDifferencesForCashier(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_reconciliation_differences
     WHERE tenant_id = $1
       AND responsible_user_id = $2
       AND status IN ('PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED',
                      'APPROVED', 'ESCALATED', 'PENDING')`,
    [tenantId, cashierUserId]
  );
  return result.rows[0].count;
}

export async function disableAssignment(
  client: PoolClient,
  input: {
    tenantId: string;
    assignmentId: string;
    actorId: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_register_assignments
     SET status = 'INACTIVE',
         disabled_by = $3,
         disabled_at = CURRENT_TIMESTAMP,
         disabled_reason = $4
     WHERE tenant_id = $1 AND id = $2
     RETURNING
       id, branch_id AS "branchId", cash_register_id AS "cashRegisterId",
       currency, cashier_user_id AS "cashierUserId", status,
       disabled_by AS "disabledByUserId", disabled_at AS "disabledAt",
       disabled_reason AS "disabledReason"`,
    [input.tenantId, input.assignmentId, input.actorId, input.reason]
  );
  return result.rows[0];
}

/**
 * Efectivo que el cajero todavía tiene en su poder, derivado del libro de
 * denominaciones (entradas menos salidas), nunca de un saldo mutable.
 *
 * Queda en cero cuando devolvió el fondo al oficial y su jornada cerró. Si
 * sigue en positivo, retirarlo de Caja produciría un descuadre: el efectivo
 * quedaría a nombre de alguien que ya no es cajero.
 */
export async function outstandingCashForCashier(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string
): Promise<{ currency: string; amount: string }[]> {
  const result = await client.query(
    `SELECT movement.currency,
            sum(
              CASE WHEN movement.direction = 'IN' THEN movement.quantity
                   ELSE -movement.quantity END
              * denomination.face_value
            )::text AS amount
     FROM cash_denomination_movements AS movement
     JOIN currency_denominations AS denomination
       ON denomination.id = movement.denomination_id
     WHERE movement.tenant_id = $1 AND movement.cashier_user_id = $2
     GROUP BY movement.currency
     HAVING sum(
       CASE WHEN movement.direction = 'IN' THEN movement.quantity
            ELSE -movement.quantity END
       * denomination.face_value
     ) <> 0`,
    [tenantId, cashierUserId]
  );
  return result.rows;
}

/**
 * Jornadas del cajero que nunca llegaron a cuadrarse: sin declaración de
 * cierre registrada. Retirarlo con una de estas abiertas dejaría un tramo de
 * su operación sin cuadre posible.
 */
export async function sessionsWithoutClosureForCashier(
  client: PoolClient,
  tenantId: string,
  cashierUserId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_sessions AS session
     WHERE session.tenant_id = $1
       AND session.responsible_user_id = $2
       AND session.status <> 'CANCELLED'
       AND NOT EXISTS (
         SELECT 1 FROM cash_session_closures AS closure
         WHERE closure.tenant_id = session.tenant_id
           AND closure.cash_session_id = session.id
       )`,
    [tenantId, cashierUserId]
  );
  return result.rows[0].count;
}
