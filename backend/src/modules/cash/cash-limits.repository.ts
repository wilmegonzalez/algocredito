import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashLimitsRepository = repository;

export type CashLimitScope = 'TENANT' | 'BRANCH' | 'VAULT' | 'OFFICER' | 'CASHIER';
export type CashLimitKind = 'SINGLE' | 'DAILY' | 'CUSTODY_CASH';
export type CashOperationType =
  | 'PAYMENT'
  | 'CASH_INFLOW'
  | 'CASH_OUTFLOW'
  | 'FUND_DELIVERY'
  | 'FUND_RETURN'
  | 'VAULT_FUND'
  | 'VAULT_WITHDRAWAL'
  | 'CUSTODY_OPEN';

/**
 * Límite efectivo resuelto en PostgreSQL: gana el más restrictivo de todos
 * los alcances que apliquen, nunca el más específico. Devuelve undefined
 * cuando no hay ninguna política configurada (operación sin tope).
 */
export async function effectiveLimit(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    vaultId: string | null;
    subjectUserId: string;
    currency: string;
    operationType: CashOperationType;
    limitKind: CashLimitKind;
    operationalDate: string;
  }
): Promise<{ policyId: string; limitAmount: string } | undefined> {
  const result = await client.query(
    `SELECT policy_id AS "policyId", limit_amount::text AS "limitAmount"
     FROM cash_effective_limit_057($1,$2,$3,$4,$5,$6,$7,$8::date)`,
    [
      input.tenantId, input.branchId, input.vaultId, input.subjectUserId,
      input.currency, input.operationType, input.limitKind, input.operationalDate
    ]
  );
  return result.rows[0];
}

/**
 * Total ya ejecutado hoy por ese alcance, derivado de los libros reales.
 */
export async function dailyOperationTotal(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    subjectUserId: string;
    currency: string;
    operationType: CashOperationType;
    operationalDate: string;
  }
): Promise<string> {
  const result = await client.query(
    `SELECT cash_daily_operation_total_057($1,$2,$3,$4,$5,$6::date)::text AS total`,
    [
      input.tenantId, input.branchId, input.subjectUserId, input.currency,
      input.operationType, input.operationalDate
    ]
  );
  return result.rows[0].total as string;
}

export async function policies(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    scopeType?: string;
    currency?: string;
    operationType?: string;
    status?: string;
    subjectUserId?: string;
  }
) {
  const result = await client.query(
    `SELECT
       policy.id,
       policy.scope_type AS "scopeType",
       policy.branch_id AS "branchId",
       branch.name AS "branchName",
       policy.vault_id AS "vaultId",
       policy.subject_user_id AS "subjectUserId",
       subject.name AS "subjectName",
       policy.currency,
       policy.operation_type AS "operationType",
       policy.max_single_amount::text AS "maxSingleAmount",
       policy.max_daily_total::text AS "maxDailyTotal",
       policy.max_custody_cash::text AS "maxCustodyCash",
       policy.status,
       policy.version,
       policy.previous_version_id AS "previousVersionId",
       policy.effective_from::text AS "effectiveFrom",
       policy.effective_until::text AS "effectiveUntil",
       policy.change_reason AS "changeReason",
       policy.created_by AS "createdByUserId",
       creator.name AS "createdBy",
       policy.created_at AS "createdAt",
       policy.disabled_by AS "disabledByUserId",
       disabler.name AS "disabledBy",
       policy.disabled_at AS "disabledAt",
       policy.disabled_reason AS "disabledReason"
     FROM cash_limit_policies AS policy
     LEFT JOIN branches AS branch
       ON branch.tenant_id = policy.tenant_id AND branch.id = policy.branch_id
     LEFT JOIN users AS subject ON subject.id = policy.subject_user_id
     JOIN users AS creator ON creator.id = policy.created_by
     LEFT JOIN users AS disabler ON disabler.id = policy.disabled_by
     WHERE policy.tenant_id = $1
       AND ($2::uuid IS NULL OR policy.branch_id = $2 OR policy.branch_id IS NULL)
       AND ($3::varchar IS NULL OR policy.scope_type = $3)
       AND ($4::char(3) IS NULL OR policy.currency = $4)
       AND ($5::varchar IS NULL OR policy.operation_type = $5)
       AND ($6::varchar IS NULL OR policy.status = $6)
       AND ($7::uuid IS NULL OR policy.subject_user_id = $7)
     ORDER BY policy.status = 'ACTIVE' DESC, policy.created_at DESC`,
    [
      input.tenantId, input.branchId, input.scopeType ?? null,
      input.currency ?? null, input.operationType ?? null,
      input.status ?? null, input.subjectUserId ?? null
    ]
  );
  return result.rows;
}

export async function policyById(
  client: PoolClient,
  tenantId: string,
  policyId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT policy.* FROM cash_limit_policies AS policy
     WHERE policy.tenant_id = $1 AND policy.id = $2
     ${lock ? 'FOR UPDATE OF policy' : ''}`,
    [tenantId, policyId]
  );
  return result.rows[0];
}

export async function activePolicyForScope(
  client: PoolClient,
  input: {
    tenantId: string;
    scopeType: CashLimitScope;
    branchId: string | null;
    vaultId: string | null;
    subjectUserId: string | null;
    currency: string;
    operationType: string;
  },
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM cash_limit_policies
     WHERE tenant_id = $1 AND status = 'ACTIVE'
       AND scope_type = $2
       AND branch_id IS NOT DISTINCT FROM $3
       AND vault_id IS NOT DISTINCT FROM $4
       AND subject_user_id IS NOT DISTINCT FROM $5
       AND currency = $6 AND operation_type = $7
     ${lock ? 'FOR UPDATE' : ''}`,
    [
      input.tenantId, input.scopeType, input.branchId, input.vaultId,
      input.subjectUserId, input.currency, input.operationType
    ]
  );
  return result.rows[0];
}

export async function createPolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    scopeType: CashLimitScope;
    branchId: string | null;
    vaultId: string | null;
    subjectUserId: string | null;
    currency: string;
    operationType: string;
    maxSingleAmount: string | null;
    maxDailyTotal: string | null;
    maxCustodyCash: string | null;
    version: number;
    previousVersionId: string | null;
    effectiveFrom: string;
    effectiveUntil: string | null;
    changeReason: string;
    actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_limit_policies (
       tenant_id, scope_type, branch_id, vault_id, subject_user_id, currency,
       operation_type, max_single_amount, max_daily_total, max_custody_cash,
       status, version, previous_version_id, effective_from, effective_until,
       change_reason, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACTIVE',$11,$12,$13,$14,$15,$16)
     RETURNING
       id, scope_type AS "scopeType", branch_id AS "branchId",
       vault_id AS "vaultId", subject_user_id AS "subjectUserId", currency,
       operation_type AS "operationType",
       max_single_amount::text AS "maxSingleAmount",
       max_daily_total::text AS "maxDailyTotal",
       max_custody_cash::text AS "maxCustodyCash",
       status, version, previous_version_id AS "previousVersionId",
       effective_from::text AS "effectiveFrom",
       effective_until::text AS "effectiveUntil",
       change_reason AS "changeReason", created_by AS "createdByUserId",
       created_at AS "createdAt"`,
    [
      input.tenantId, input.scopeType, input.branchId, input.vaultId,
      input.subjectUserId, input.currency, input.operationType,
      input.maxSingleAmount, input.maxDailyTotal, input.maxCustodyCash,
      input.version, input.previousVersionId, input.effectiveFrom,
      input.effectiveUntil, input.changeReason, input.actorId
    ]
  );
  return result.rows[0];
}

/**
 * Retirar una política nunca borra la fila: queda INACTIVE con autor, momento
 * y motivo, y sigue explicando los límites que estuvieron vigentes.
 */
export async function disablePolicy(
  client: PoolClient,
  input: { tenantId: string; policyId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_limit_policies
     SET status = 'INACTIVE', disabled_by = $3, disabled_at = CURRENT_TIMESTAMP,
         disabled_reason = $4
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, scope_type AS "scopeType", status,
       disabled_by AS "disabledByUserId", disabled_at AS "disabledAt",
       disabled_reason AS "disabledReason"`,
    [input.tenantId, input.policyId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function exceptionRequests(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    subjectUserId?: string;
    operationalDate?: string;
  }
) {
  const result = await client.query(
    `SELECT
       request.id,
       request.branch_id AS "branchId",
       branch.name AS "branchName",
       request.vault_id AS "vaultId",
       request.policy_id AS "policyId",
       request.currency,
       request.operation_type AS "operationType",
       request.limit_kind AS "limitKind",
       request.limit_amount::text AS "limitAmount",
       request.requested_amount::text AS "requestedAmount",
       request.difference_amount::text AS "differenceAmount",
       request.subject_user_id AS "subjectUserId",
       subject.name AS "subjectName",
       request.operational_date::text AS "operationalDate",
       request.status,
       request.request_reason AS "requestReason",
       request.requested_by AS "requestedByUserId",
       requester.name AS "requestedBy",
       request.requested_at AS "requestedAt",
       request.decided_by AS "decidedByUserId",
       decider.name AS "decidedBy",
       request.decided_at AS "decidedAt",
       request.decision_reason AS "decisionReason",
       request.reauthenticated_at AS "reauthenticatedAt",
       request.consumed_at AS "consumedAt",
       request.consumed_operation_type AS "consumedOperationType",
       request.consumed_operation_id AS "consumedOperationId"
     FROM cash_limit_exception_requests AS request
     JOIN branches AS branch
       ON branch.tenant_id = request.tenant_id AND branch.id = request.branch_id
     JOIN users AS subject ON subject.id = request.subject_user_id
     JOIN users AS requester ON requester.id = request.requested_by
     LEFT JOIN users AS decider ON decider.id = request.decided_by
     WHERE request.tenant_id = $1
       AND ($2::uuid IS NULL OR request.branch_id = $2)
       AND ($3::varchar IS NULL OR request.status = $3)
       AND ($4::uuid IS NULL OR request.subject_user_id = $4)
       AND ($5::date IS NULL OR request.operational_date = $5::date)
     ORDER BY request.status = 'PENDING' DESC, request.requested_at DESC`,
    [
      input.tenantId, input.branchId, input.status ?? null,
      input.subjectUserId ?? null, input.operationalDate ?? null
    ]
  );
  return result.rows;
}

export async function exceptionRequestById(
  client: PoolClient,
  tenantId: string,
  requestId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT request.* FROM cash_limit_exception_requests AS request
     WHERE request.tenant_id = $1 AND request.id = $2
     ${lock ? 'FOR UPDATE OF request' : ''}`,
    [tenantId, requestId]
  );
  return result.rows[0];
}

export async function createExceptionRequest(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string | null;
    policyId: string;
    currency: string;
    operationType: CashOperationType;
    limitKind: CashLimitKind;
    limitAmount: string;
    requestedAmount: string;
    differenceAmount: string;
    subjectUserId: string;
    operationalDate: string;
    requestReason: string;
    actorId: string;
    idempotencyKey: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_limit_exception_requests (
       tenant_id, branch_id, vault_id, policy_id, currency, operation_type,
       limit_kind, limit_amount, requested_amount, difference_amount,
       subject_user_id, operational_date, status, request_reason,
       requested_by, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,'PENDING',$13,$14,$15)
     RETURNING
       id, branch_id AS "branchId", vault_id AS "vaultId",
       policy_id AS "policyId", currency, operation_type AS "operationType",
       limit_kind AS "limitKind", limit_amount::text AS "limitAmount",
       requested_amount::text AS "requestedAmount",
       difference_amount::text AS "differenceAmount",
       subject_user_id AS "subjectUserId",
       operational_date::text AS "operationalDate", status,
       request_reason AS "requestReason", requested_by AS "requestedByUserId",
       requested_at AS "requestedAt"`,
    [
      input.tenantId, input.branchId, input.vaultId, input.policyId,
      input.currency, input.operationType, input.limitKind, input.limitAmount,
      input.requestedAmount, input.differenceAmount, input.subjectUserId,
      input.operationalDate, input.requestReason, input.actorId,
      input.idempotencyKey
    ]
  );
  return result.rows[0];
}

/**
 * La condición `decided_by <> requested_by`/`<> subject_user_id` está además
 * en un CHECK de la tabla: aunque alguien llamara directo al repositorio, la
 * base de datos rechaza la autoaprobación.
 */
export async function decideExceptionRequest(
  client: PoolClient,
  input: {
    tenantId: string;
    requestId: string;
    decision: 'APPROVED' | 'REJECTED';
    actorId: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_limit_exception_requests
     SET status = $3, decided_by = $4, decided_at = CURRENT_TIMESTAMP,
         decision_reason = $5, reauthenticated_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'
     RETURNING
       id, branch_id AS "branchId", status,
       limit_amount::text AS "limitAmount",
       requested_amount::text AS "requestedAmount",
       difference_amount::text AS "differenceAmount",
       decided_by AS "decidedByUserId", decided_at AS "decidedAt",
       decision_reason AS "decisionReason",
       reauthenticated_at AS "reauthenticatedAt"`,
    [input.tenantId, input.requestId, input.decision, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function cancelExceptionRequest(
  client: PoolClient,
  input: { tenantId: string; requestId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE cash_limit_exception_requests
     SET status = 'CANCELLED', cancelled_by = $3, cancelled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'
     RETURNING id, status, cancelled_by AS "cancelledByUserId",
       cancelled_at AS "cancelledAt"`,
    [input.tenantId, input.requestId, input.actorId]
  );
  return result.rows[0];
}

/**
 * Consume la autorización dentro de la misma transacción financiera. El
 * índice único de consumo y la condición `status = 'APPROVED'` garantizan que
 * dos operaciones concurrentes nunca reutilicen la misma excepción.
 */
export async function consumeExceptionRequest(
  client: PoolClient,
  input: {
    tenantId: string;
    requestId: string;
    operationType: CashOperationType;
    operationId: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_limit_exception_requests
     SET status = 'CONSUMED', consumed_at = CURRENT_TIMESTAMP,
         consumed_operation_type = $3, consumed_operation_id = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'APPROVED'
     RETURNING id, status, consumed_at AS "consumedAt",
       consumed_operation_type AS "consumedOperationType",
       consumed_operation_id AS "consumedOperationId"`,
    [input.tenantId, input.requestId, input.operationType, input.operationId]
  );
  return result.rows[0];
}
