import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashVaultRepository = repository;

const VAULT_NET_SQL = "sum(CASE WHEN direction = 'INFLOW' THEN amount ELSE -amount END)";

// --- Política de custodia --------------------------------------------------

export async function currentCustodyPolicy(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT id, version, officer_allocation_percent::text AS "officerAllocationPercent",
            change_reason AS "changeReason", created_by AS "createdBy",
            created_at AS "createdAt"
     FROM cash_custody_policy_versions
     WHERE tenant_id = $1 AND is_current = true`,
    [tenantId]
  );
  return result.rows[0];
}

export async function updateCustodyPolicy(
  client: PoolClient,
  input: {
    tenantId: string;
    officerAllocationPercent: number;
    reason: string;
    actorId: string;
  }
) {
  await client.query(
    `UPDATE cash_custody_policy_versions
     SET is_current = false
     WHERE tenant_id = $1 AND is_current = true`,
    [input.tenantId]
  );
  const nextVersion = await client.query(
    `SELECT coalesce(max(version), 0) + 1 AS "nextVersion"
     FROM cash_custody_policy_versions WHERE tenant_id = $1`,
    [input.tenantId]
  );
  const result = await client.query(
    `INSERT INTO cash_custody_policy_versions (
       tenant_id, version, officer_allocation_percent, is_current,
       change_reason, created_by
     ) VALUES ($1, $2, $3, true, $4, $5)
     RETURNING id, version, officer_allocation_percent::text AS "officerAllocationPercent",
               change_reason AS "changeReason", created_by AS "createdBy",
               created_at AS "createdAt"`,
    [
      input.tenantId, nextVersion.rows[0].nextVersion,
      input.officerAllocationPercent, input.reason, input.actorId
    ]
  );
  return result.rows[0];
}

export async function custodyPolicyHistory(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT id, version, officer_allocation_percent::text AS "officerAllocationPercent",
            is_current AS "isCurrent", change_reason AS "changeReason",
            created_by AS "createdBy", created_at AS "createdAt"
     FROM cash_custody_policy_versions
     WHERE tenant_id = $1
     ORDER BY version DESC`,
    [tenantId]
  );
  return result.rows;
}

// --- Bóveda ------------------------------------------------------------

export async function ensureVault(
  client: PoolClient,
  input: { tenantId: string; branchId: string; currency: string; actorId: string }
) {
  await client.query(
    `INSERT INTO cash_branch_vaults (tenant_id, branch_id, currency, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, branch_id, currency) DO NOTHING`,
    [input.tenantId, input.branchId, input.currency, input.actorId]
  );
  const result = await client.query(
    `SELECT id, tenant_id AS "tenantId", branch_id AS "branchId", currency,
            status
     FROM cash_branch_vaults
     WHERE tenant_id = $1 AND branch_id = $2 AND currency = $3`,
    [input.tenantId, input.branchId, input.currency]
  );
  return result.rows[0];
}

export async function vaultById(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT vault.*, branch.name AS branch_name
     FROM cash_branch_vaults AS vault
     JOIN branches AS branch
       ON branch.tenant_id = vault.tenant_id AND branch.id = vault.branch_id
     WHERE vault.tenant_id = $1 AND vault.id = $2
     ${lock ? 'FOR UPDATE OF vault' : ''}`,
    [tenantId, vaultId]
  );
  return result.rows[0];
}

export async function vaultsForBranch(
  client: PoolClient,
  tenantId: string,
  branchId: string | null
) {
  const result = await client.query(
    `SELECT vault.id, vault.branch_id AS "branchId", branch.name AS "branchName",
            vault.currency, vault.status
     FROM cash_branch_vaults AS vault
     JOIN branches AS branch
       ON branch.tenant_id = vault.tenant_id AND branch.id = vault.branch_id
     WHERE vault.tenant_id = $1
       AND ($2::uuid IS NULL OR vault.branch_id = $2)
     ORDER BY branch.name, vault.currency`,
    [tenantId, branchId]
  );
  return result.rows;
}

export async function vaultBalance(
  client: PoolClient,
  tenantId: string,
  vaultId: string
): Promise<string> {
  const result = await client.query(
    `SELECT coalesce(${VAULT_NET_SQL}, 0)::text AS balance
     FROM cash_vault_movements
     WHERE tenant_id = $1 AND vault_id = $2 AND status = 'POSTED'`,
    [tenantId, vaultId]
  );
  return result.rows[0].balance;
}

export async function readVaultReport(client: PoolClient, input: {
  tenantId: string; branchId: string | null; from: string; to: string; offset: number; limit: number;
}) {
  const source = `FROM cash_vault_movements movement
    JOIN cash_branch_vaults vault ON vault.tenant_id=movement.tenant_id AND vault.id=movement.vault_id
    JOIN branches branch ON branch.tenant_id=vault.tenant_id AND branch.id=vault.branch_id
    WHERE movement.tenant_id=$1 AND ($2::uuid IS NULL OR vault.branch_id=$2)`;
  const scoped = [input.tenantId, input.branchId];
  const period = `${source} AND movement.operational_date BETWEEN $3::date AND $4::date`;
  const rows = await client.query(`SELECT movement.id, branch.name AS "branchName", vault.currency,
      movement.operational_date::text AS "operationalDate", movement.movement_type AS "movementType",
      movement.direction, movement.status, movement.amount::text AS amount,
      count(*) OVER()::int AS "totalCount" ${period}
    ORDER BY movement.operational_date DESC, movement.created_at DESC, movement.id LIMIT $5 OFFSET $6`,
  [...scoped, input.from, input.to, input.limit, input.offset]);
  const current = await client.query<{ currency: string; value: string }>(
    `SELECT vault.currency, ${VAULT_NET_SQL}::text AS value ${source}
      AND movement.status='POSTED' GROUP BY vault.currency ORDER BY vault.currency`, scoped);
  const total = rows.rows[0]?.totalCount ?? (input.offset
    ? (await client.query(`SELECT count(*)::int AS total ${period}`, [...scoped, input.from, input.to])).rows[0]?.total ?? 0 : 0);
  return { rows: rows.rows.map(({ totalCount: _totalCount, ...row }) => row), total, current: current.rows };
}

export type VaultSourceType =
  | 'VAULT_FUNDING'
  | 'VAULT_WITHDRAWAL'
  | 'OFFICER_ALLOCATION'
  | 'OFFICER_RETURN'
  | 'CASH_TRANSFER'
  | 'DIFFERENCE_COMPENSATION'
  | 'VAULT_DAY_ADJUSTMENT';

export interface VaultDenominationLine {
  denominationId: string;
  quantity: number;
}

/**
 * Escribe un movimiento de bóveda y, con él, los billetes que lo componen.
 *
 * Las dos cosas viajan juntas a propósito: el importe y el desglose son la
 * misma cantidad contada dos veces, y un disparador diferido aborta la
 * transacción entera si al cerrarla no coinciden. Por eso las líneas no son
 * opcionales salvo en los movimientos que el propio llamador marca como no
 * denominados —los anteriores a que la bóveda llevara inventario—.
 */
export async function createVaultMovement(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string;
    currency: string;
    movementType: 'FUND_IN' | 'ALLOCATE_TO_OFFICER' | 'RETURN_FROM_OFFICER' | 'WITHDRAWAL' | 'FORMAL_ADJUSTMENT';
    direction: 'INFLOW' | 'OUTFLOW';
    amount: string | number;
    operationalDate: string;
    reason: string;
    relatedCustodyId?: string | null;
    sourceType: VaultSourceType;
    sourceId?: string | null;
    lines: readonly VaultDenominationLine[];
    actorId: string;
    idempotencyKey: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_vault_movements (
       tenant_id, branch_id, vault_id, currency, movement_type, direction,
       amount, operational_date, reason, related_custody_id, created_by,
       idempotency_key, source_type, source_id, denominated
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11,$12,$13,$14,true)
     ON CONFLICT (tenant_id, vault_id, idempotency_key)
       DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id, movement_type AS "movementType", direction,
               amount::text AS amount, reason, created_at AS "createdAt",
               (xmax = 0) AS "inserted"`,
    [
      input.tenantId, input.branchId, input.vaultId, input.currency,
      input.movementType, input.direction, input.amount,
      input.operationalDate, input.reason, input.relatedCustodyId ?? null,
      input.actorId, input.idempotencyKey, input.sourceType,
      input.sourceId ?? null
    ]
  );
  const movement = result.rows[0];
  /*
   * Reintento de la misma operación: la clave de idempotencia devolvió el
   * movimiento que ya existía, con su desglose ya escrito. Volver a insertarlo
   * chocaría contra la unicidad por denominación, que es justo lo que evita
   * que un doble clic duplique billetes.
   */
  if (!movement.inserted) return movement;

  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_vault_denomination_movements (
         tenant_id, branch_id, vault_id, vault_movement_id, denomination_id,
         currency, direction, quantity, source_type, source_id,
         operational_date, created_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::date,$12)`,
      [
        input.tenantId, input.branchId, input.vaultId, movement.id,
        line.denominationId, input.currency,
        input.direction === 'INFLOW' ? 'IN' : 'OUT', line.quantity,
        input.sourceType, input.sourceId ?? null,
        input.operationalDate, input.actorId
      ]
    );
  }
  return movement;
}

/**
 * Inventario físico de la bóveda: qué billetes hay y cuántos.
 *
 * Es la suma del libro, nunca un campo. Solo devuelve denominaciones con
 * existencias distintas de cero, como el inventario del cajero.
 */
export async function vaultInventory(
  client: PoolClient,
  tenantId: string,
  vaultId: string
) {
  const result = await client.query(
    `SELECT denomination_id AS "denominationId",
            face_value::text AS "faceValue",
            kind, currency, quantity
       FROM cash_vault_inventory_114($1, $2)`,
    [tenantId, vaultId]
  );
  return result.rows as Array<{
    denominationId: string;
    faceValue: string;
    kind: string;
    currency: string;
    quantity: number;
  }>;
}

export async function vaultMovements(
  client: PoolClient,
  tenantId: string,
  vaultId: string
) {
  const result = await client.query(
    `SELECT movement.id, movement.movement_type AS "movementType",
            movement.direction, movement.amount::text AS amount,
            movement.operational_date::text AS "operationalDate",
            movement.reason, movement.status,
            movement.related_custody_id AS "relatedCustodyId",
            movement.created_by AS "createdByUserId",
            creator.name AS "createdBy",
            movement.created_at AS "createdAt"
     FROM cash_vault_movements AS movement
     JOIN users AS creator ON creator.id = movement.created_by
     WHERE movement.tenant_id = $1 AND movement.vault_id = $2
     ORDER BY movement.created_at DESC
     LIMIT 200`,
    [tenantId, vaultId]
  );
  return result.rows;
}

// --- Custodia del oficial ------------------------------------------------

export async function activeCustodyForVault(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT * FROM cash_officer_custodies
     WHERE tenant_id = $1 AND vault_id = $2
       AND status IN ('OPEN', 'REOPENED')
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, vaultId]
  );
  return result.rows[0];
}

export async function activeCustodyForOfficer(
  client: PoolClient,
  tenantId: string,
  officerUserId: string,
  currency: string
) {
  const result = await client.query(
    `SELECT * FROM cash_officer_custodies
     WHERE tenant_id = $1 AND officer_user_id = $2 AND currency = $3
       AND status IN ('OPEN', 'REOPENED')`,
    [tenantId, officerUserId, currency]
  );
  return result.rows[0];
}

export async function createCustody(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string;
    officerUserId: string;
    currency: string;
    operationalDate: string;
    custodyCode: string;
    policyVersionId: string;
    vaultBalanceAtOpen: string;
    allocationPercent: string | number;
    allocatedAmount: string;
    openedBy: string;
    idempotencyKey: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_officer_custodies (
       tenant_id, branch_id, vault_id, officer_user_id, currency,
       operational_date, custody_code, policy_version_id,
       vault_balance_at_open, allocation_percent, allocated_amount,
       opened_by, idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (tenant_id, officer_user_id, idempotency_key)
       DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id, branch_id AS "branchId", vault_id AS "vaultId",
               officer_user_id AS "officerUserId", currency,
               operational_date::text AS "operationalDate",
               custody_code AS "custodyCode",
               vault_balance_at_open::text AS "vaultBalanceAtOpen",
               allocation_percent::text AS "allocationPercent",
               allocated_amount::text AS "allocatedAmount",
               opened_at AS "openedAt", status`,
    [
      input.tenantId, input.branchId, input.vaultId, input.officerUserId,
      input.currency, input.operationalDate, input.custodyCode,
      input.policyVersionId, input.vaultBalanceAtOpen,
      input.allocationPercent, input.allocatedAmount, input.openedBy,
      input.idempotencyKey
    ]
  );
  return result.rows[0];
}

export async function custodyById(
  client: PoolClient,
  tenantId: string,
  custodyId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT custody.*, branch.name AS branch_name,
            officer.name AS officer_name
     FROM cash_officer_custodies AS custody
     JOIN branches AS branch
       ON branch.tenant_id = custody.tenant_id AND branch.id = custody.branch_id
     JOIN users AS officer ON officer.id = custody.officer_user_id
     WHERE custody.tenant_id = $1 AND custody.id = $2
     ${lock ? 'FOR UPDATE OF custody' : ''}`,
    [tenantId, custodyId]
  );
  return result.rows[0];
}

export async function listCustodies(
  client: PoolClient,
  input: { tenantId: string; branchId: string | null; status?: string; officerUserId?: string | null }
) {
  const result = await client.query(
    `SELECT custody.id, custody.branch_id AS "branchId", branch.name AS "branchName",
            custody.officer_user_id AS "officerUserId", officer.name AS "officerName",
            custody.currency, custody.operational_date::text AS "operationalDate",
            custody.custody_code AS "custodyCode",
            custody.allocated_amount::text AS "allocatedAmount",
            custody.status, custody.opened_at AS "openedAt"
     FROM cash_officer_custodies AS custody
     JOIN branches AS branch
       ON branch.tenant_id = custody.tenant_id AND branch.id = custody.branch_id
     JOIN users AS officer ON officer.id = custody.officer_user_id
     WHERE custody.tenant_id = $1
       AND ($2::uuid IS NULL OR custody.branch_id = $2)
       AND ($3::varchar IS NULL OR custody.status = $3)
       AND ($4::uuid IS NULL OR custody.officer_user_id = $4)
     ORDER BY custody.operational_date DESC, custody.opened_at DESC`,
    [input.tenantId, input.branchId, input.status ?? null, input.officerUserId ?? null]
  );
  return result.rows;
}

/**
 * Efectivo restante del oficial = asignado - entregado (confirmado o
 * pendiente de confirmar) + devuelto confirmado. Se deriva siempre del
 * libro de entregas; nunca es un contador mutable.
 */
export async function custodyAvailableCash(
  client: PoolClient,
  tenantId: string,
  custodyId: string
) {
  /*
   * Todo lo que salió o entró de la custodia por cualquiera de los dos
   * circuitos —entregas y traspasos— cuenta aquí, y cuenta desde el momento
   * en que el efectivo queda comprometido: una entrega pendiente ya no está
   * disponible, un traspaso solicitado tampoco. Lo que vuelve solo cuenta
   * cuando alguien lo contó: devoluciones confirmadas, traspasos recibidos.
   *
   * Un traspaso rechazado tras despacharse sigue fuera hasta que se reversa
   * (el efectivo vuelve al oficial y se anota); uno reversado que sí se había
   * recibido conserva su efecto, porque su reverso es otro traspaso con su
   * propio recuento.
   */
  const result = await client.query(
    `WITH entregas AS (
       SELECT
         coalesce(sum(CASE WHEN direction = 'OFFICER_TO_CASHIER'
                            AND status IN ('PENDING_CONFIRMATION', 'CONFIRMED')
                          THEN amount ELSE 0 END), 0) AS delivered_or_pending,
         coalesce(sum(CASE WHEN direction = 'OFFICER_TO_CASHIER'
                            AND status = 'PENDING_CONFIRMATION'
                          THEN amount ELSE 0 END), 0) AS pending_confirmation,
         coalesce(sum(CASE WHEN direction = 'CASHIER_TO_OFFICER'
                            AND status = 'CONFIRMED'
                          THEN amount ELSE 0 END), 0) AS returned_by_cashiers
       FROM cash_fund_deliveries
       WHERE tenant_id = $1 AND custody_id = $2
     ),
     traspasos AS (
       SELECT
         coalesce(sum(CASE
           WHEN transfer_type IN ('OFFICER_TO_CASHIER', 'OFFICER_TO_VAULT')
                AND (
                  status IN ('REQUESTED', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'RECONCILED')
                  OR (status = 'REVERSED' AND received_at IS NOT NULL)
                  OR (status = 'REJECTED' AND dispatched_at IS NOT NULL AND reversed_at IS NULL)
                )
           THEN amount ELSE 0 END), 0) AS sent_or_reserved,
         coalesce(sum(CASE
           WHEN transfer_type IN ('VAULT_TO_OFFICER', 'CASHIER_TO_OFFICER')
                AND (
                  status IN ('RECEIVED', 'RECONCILED')
                  OR (status = 'REVERSED' AND received_at IS NOT NULL)
                )
           THEN coalesce(confirmed_amount, amount) ELSE 0 END), 0) AS received
       FROM cash_transfers
       WHERE tenant_id = $1 AND custody_id = $2
     )
     SELECT
       custody.allocated_amount::text AS "allocatedAmount",
       entregas.delivered_or_pending::text AS "deliveredOrPending",
       entregas.pending_confirmation::text AS "pendingConfirmation",
       entregas.returned_by_cashiers::text AS "returnedByCashiers",
       traspasos.sent_or_reserved::text AS "transfersOut",
       traspasos.received::text AS "transfersIn",
       (custody.allocated_amount
        - entregas.delivered_or_pending + entregas.returned_by_cashiers
        - traspasos.sent_or_reserved + traspasos.received)::text AS "remainingCashRaw"
     FROM cash_officer_custodies AS custody
     CROSS JOIN entregas
     CROSS JOIN traspasos
     WHERE custody.tenant_id = $1 AND custody.id = $2`,
    [tenantId, custodyId]
  );
  const row = result.rows[0];
  return {
    allocatedAmount: row.allocatedAmount as string,
    deliveredOrPending: row.deliveredOrPending as string,
    pendingConfirmation: row.pendingConfirmation as string,
    returnedByCashiers: row.returnedByCashiers as string,
    transfersOut: row.transfersOut as string,
    transfersIn: row.transfersIn as string,
    remainingCash: String(row.remainingCashRaw)
  };
}

/**
 * La custodia abierta de un oficial, bloqueada: es la autoridad del saldo que
 * las entregas y los traspasos consumen, y dos peticiones sobre el mismo
 * efectivo tienen que pasar por aquí una detrás de otra.
 */
export async function activeCustodyForOfficerForUpdate(
  client: PoolClient,
  tenantId: string,
  officerUserId: string,
  currency: string
) {
  const result = await client.query(
    `SELECT * FROM cash_officer_custodies
     WHERE tenant_id = $1 AND officer_user_id = $2 AND currency = $3
       AND status IN ('OPEN', 'REOPENED')
     FOR UPDATE`,
    [tenantId, officerUserId, currency]
  );
  return result.rows[0];
}

export async function markCustodyLastActivity(
  client: PoolClient,
  tenantId: string,
  custodyId: string
) {
  await client.query(
    `UPDATE cash_officer_custodies
     SET last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, custodyId]
  );
}

// --- Cierre de custodia (mismo patrón versionado que el cuadre del cajero) -

export async function createCustodyClosure(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    custodyId: string;
    actorId: string;
    expectedTotal: string;
    declaredTotal: string;
    differenceTotal: string;
    snapshot: Record<string, unknown>;
    lines: Array<{
      denominationId: string;
      expectedQuantity: number;
      declaredQuantity: number;
      differenceQuantity: number;
      currency: string;
    }>;
  }
) {
  const revisionResult = await client.query(
    `SELECT coalesce(max(revision), 0)::int + 1 AS revision
     FROM cash_officer_custody_closures
     WHERE tenant_id = $1 AND custody_id = $2`,
    [input.tenantId, input.custodyId]
  );
  const revision = revisionResult.rows[0].revision;
  const closureResult = await client.query(
    `INSERT INTO cash_officer_custody_closures (
       tenant_id, branch_id, custody_id, revision, expected_total,
       declared_total, difference_total, submitted_by, snapshot
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
     RETURNING id, revision, status,
               expected_total::text AS "expectedTotal",
               declared_total::text AS "declaredTotal",
               difference_total::text AS "differenceTotal",
               submitted_at AS "submittedAt"`,
    [
      input.tenantId, input.branchId, input.custodyId, revision,
      input.expectedTotal, input.declaredTotal, input.differenceTotal,
      input.actorId, JSON.stringify(input.snapshot)
    ]
  );
  const closure = closureResult.rows[0];
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_officer_custody_closure_denomination_lines (
         tenant_id, branch_id, closure_id, denomination_id, currency,
         expected_quantity, declared_quantity, difference_quantity
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        input.tenantId, input.branchId, closure.id, line.denominationId,
        line.currency, line.expectedQuantity, line.declaredQuantity,
        line.differenceQuantity
      ]
    );
  }
  await client.query(
    `UPDATE cash_officer_custodies
     SET status = 'SUBMITTED', submitted_at = CURRENT_TIMESTAMP,
         last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.custodyId]
  );
  return closure;
}

/** Billetes declarados en una revisión de cierre de custodia. */
export async function custodyClosureLines(
  client: PoolClient,
  tenantId: string,
  closureId: string
) {
  const result = await client.query(
    `SELECT denomination_id AS "denominationId", declared_quantity AS quantity
       FROM cash_officer_custody_closure_denomination_lines
      WHERE tenant_id = $1 AND closure_id = $2 AND declared_quantity > 0
      ORDER BY denomination_id`,
    [tenantId, closureId]
  );
  return result.rows as Array<{ denominationId: string; quantity: number }>;
}

export async function currentCustodyClosureForUpdate(
  client: PoolClient,
  tenantId: string,
  custodyId: string
) {
  const result = await client.query(
    `SELECT * FROM cash_officer_custody_closures
     WHERE tenant_id = $1 AND custody_id = $2
     ORDER BY revision DESC LIMIT 1
     FOR UPDATE`,
    [tenantId, custodyId]
  );
  return result.rows[0];
}

export async function markCustodyUnderReview(
  client: PoolClient,
  input: { tenantId: string; custodyId: string; closureId: string; actorId: string; reason: string }
) {
  await client.query(
    `UPDATE cash_officer_custody_closures
     SET status = 'UNDER_REVIEW', reviewed_by = $4,
         reviewed_at = CURRENT_TIMESTAMP, review_reason = $5
     WHERE tenant_id = $1 AND id = $2 AND custody_id = $3`,
    [input.tenantId, input.closureId, input.custodyId, input.actorId, input.reason]
  );
  const result = await client.query(
    `UPDATE cash_officer_custodies
     SET status = 'UNDER_REVIEW', reviewed_by = $3, reviewed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reviewed_at AS "reviewedAt"`,
    [input.tenantId, input.custodyId, input.actorId]
  );
  return result.rows[0];
}

export async function decideCustodyClosure(
  client: PoolClient,
  input: {
    tenantId: string;
    custodyId: string;
    closureId: string;
    actorId: string;
    decision: 'APPROVE' | 'REJECT';
    reason: string;
  }
) {
  const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  await client.query(
    `UPDATE cash_officer_custody_closures
     SET status = $4, reviewed_by = $5, reviewed_at = CURRENT_TIMESTAMP,
         review_reason = $6
     WHERE tenant_id = $1 AND id = $2 AND custody_id = $3`,
    [input.tenantId, input.closureId, input.custodyId, status, input.actorId, input.reason]
  );
  const result = await client.query(
    `UPDATE cash_officer_custodies
     SET status = $3::varchar, reviewed_by = $4, reviewed_at = CURRENT_TIMESTAMP,
         rejection_reason = CASE WHEN $3::varchar = 'REJECTED' THEN $5 ELSE NULL END
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reviewed_at AS "reviewedAt"`,
    [input.tenantId, input.custodyId, status, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function closeCustody(
  client: PoolClient,
  input: { tenantId: string; custodyId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_officer_custodies
     SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP, closing_reason = $3
     WHERE tenant_id = $1 AND id = $2 AND status = 'APPROVED'
     RETURNING id, status, closed_at AS "closedAt"`,
    [input.tenantId, input.custodyId, input.reason]
  );
  return result.rows[0];
}

export async function closeCustodyDirect(
  client: PoolClient,
  input: { tenantId: string; custodyId: string; closureId: string; reason: string }
) {
  await client.query(
    `UPDATE cash_officer_custody_closures
     SET status = CASE WHEN status = 'APPROVED' THEN status ELSE 'CLOSED_DIRECT' END,
         review_reason = CASE WHEN status = 'APPROVED' THEN review_reason ELSE $4 END
     WHERE tenant_id = $1 AND id = $2 AND custody_id = $3
       AND status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED')`,
    [input.tenantId, input.closureId, input.custodyId, input.reason]
  );
  const result = await client.query(
    `UPDATE cash_officer_custodies
     SET status = 'CLOSED', closed_at = CURRENT_TIMESTAMP, closing_reason = $3,
         last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2
       AND status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED')
     RETURNING id, status, closed_at AS "closedAt"`,
    [input.tenantId, input.custodyId, input.reason]
  );
  return result.rows[0];
}

export async function reopenCustody(
  client: PoolClient,
  input: { tenantId: string; custodyId: string; actorId: string; reason: string }
) {
  await client.query(
    `UPDATE cash_officer_custody_closures
     SET status = CASE
       WHEN status IN ('SUBMITTED','UNDER_REVIEW','REJECTED') THEN 'SUPERSEDED'
       ELSE status
     END
     WHERE tenant_id = $1 AND custody_id = $2
       AND revision = (
         SELECT max(revision) FROM cash_officer_custody_closures
         WHERE tenant_id = $1 AND custody_id = $2
       )`,
    [input.tenantId, input.custodyId]
  );
  const result = await client.query(
    `UPDATE cash_officer_custodies
     SET status = 'REOPENED', reopened_at = CURRENT_TIMESTAMP,
         reopened_by = $3, reopen_reason = $4, submitted_at = NULL,
         reviewed_by = NULL, reviewed_at = NULL, rejection_reason = NULL,
         closed_at = NULL
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reopened_at AS "reopenedAt"`,
    [input.tenantId, input.custodyId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function custodyClosureDetail(
  client: PoolClient,
  tenantId: string,
  custodyId: string
) {
  const closures = await client.query(
    `SELECT id, revision, status,
            expected_total::text AS "expectedTotal",
            declared_total::text AS "declaredTotal",
            difference_total::text AS "differenceTotal",
            submitted_at AS "submittedAt", reviewed_at AS "reviewedAt",
            review_reason AS "reviewReason"
     FROM cash_officer_custody_closures
     WHERE tenant_id = $1 AND custody_id = $2
     ORDER BY revision DESC`,
    [tenantId, custodyId]
  );
  const lines = await client.query(
    `SELECT line.closure_id AS "closureId", line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue", denomination.kind,
            line.expected_quantity AS "expectedQuantity",
            line.declared_quantity AS "declaredQuantity",
            line.difference_quantity AS "differenceQuantity"
     FROM cash_officer_custody_closure_denomination_lines AS line
     JOIN currency_denominations AS denomination
       ON denomination.id = line.denomination_id
     WHERE line.tenant_id = $1
       AND line.closure_id = ANY($2::uuid[])
     ORDER BY denomination.face_value DESC`,
    [tenantId, closures.rows.map((row) => row.id)]
  );
  return closures.rows.map((closure) => ({
    ...closure,
    lines: lines.rows.filter((line) => line.closureId === closure.id)
  }));
}
