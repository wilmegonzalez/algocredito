import type { PoolClient } from 'pg';
import { CLOSED_DIFFERENCE_STATUSES } from './cash-differences.repository.js';
import { repository } from '../../core/database/repository.js';

export const cashVaultDayRepository = repository;

/**
 * El día abierto de una bóveda, si lo hay.
 *
 * Una bóveda tiene como mucho uno sin cerrar —lo defiende un índice único
 * parcial—, así que esta consulta devuelve cero filas o una. Con `lock` toma
 * el cerrojo de la fila: dos cierres simultáneos del mismo día se serializan
 * en vez de escribir los dos.
 */
export async function currentVaultDay(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  lock = false
) {
  const result = await client.query(
    // La fecha operativa se pide como texto a propósito. El controlador de
    // PostgreSQL entrega una columna `date` como Date de JavaScript a
    // medianoche local, y convertirla de vuelta a texto puede correr el día
    // según la zona en la que corra el proceso. La fecha de negocio no admite
    // ese margen: viaja tal cual la guardó la base.
    `SELECT day.*, day.business_date::text AS "businessDate"
       FROM cash_vault_days AS day
      WHERE day.tenant_id = $1 AND day.vault_id = $2 AND day.status <> 'CLOSED'
      ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, vaultId]
  );
  return result.rows[0];
}

/** El último día cerrado: de él arrastra el siguiente. */
export async function lastClosedVaultDay(
  client: PoolClient,
  tenantId: string,
  vaultId: string
) {
  const result = await client.query(
    `SELECT day.*, day.business_date::text AS "businessDate"
       FROM cash_vault_days AS day
      WHERE day.tenant_id = $1 AND day.vault_id = $2 AND day.status = 'CLOSED'
      ORDER BY day.business_date DESC, day.closed_at DESC
      LIMIT 1`,
    [tenantId, vaultId]
  );
  return result.rows[0];
}

export async function vaultDayByDate(
  client: PoolClient,
  tenantId: string,
  vaultId: string,
  businessDate: string
) {
  const result = await client.query(
    `SELECT day.*, day.business_date::text AS "businessDate"
       FROM cash_vault_days AS day
      WHERE day.tenant_id = $1 AND day.vault_id = $2
        AND day.business_date = $3::date`,
    [tenantId, vaultId, businessDate]
  );
  return result.rows[0];
}

export async function createVaultDay(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    vaultId: string;
    currency: string;
    businessDate: string;
    openingExpected: string;
    openingDeclared: string;
    openingDifference: string;
    openingDifferenceId: string | null;
    previousDayId: string | null;
    notes: string | null;
    actorId: string;
    idempotencyKey: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_vault_days (
       tenant_id, branch_id, vault_id, currency, business_date,
       opening_expected, opening_declared, opening_difference,
       opening_difference_id, previous_day_id, notes, opened_by,
       idempotency_key
     ) VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13)
     RETURNING id, business_date::text AS "businessDate", status,
               opening_expected::text AS "openingExpected",
               opening_declared::text AS "openingDeclared",
               opening_difference::text AS "openingDifference",
               previous_day_id AS "previousDayId",
               opened_at AS "openedAt"`,
    [
      input.tenantId, input.branchId, input.vaultId, input.currency,
      input.businessDate, input.openingExpected, input.openingDeclared,
      input.openingDifference, input.openingDifferenceId, input.previousDayId,
      input.notes, input.actorId, input.idempotencyKey
    ]
  );
  return result.rows[0];
}

export async function closeVaultDay(
  client: PoolClient,
  input: {
    tenantId: string;
    vaultDayId: string;
    closingExpected: string;
    closingDeclared: string;
    closingDifference: string;
    closingDifferenceId: string | null;
    notes: string | null;
    actorId: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_vault_days
        SET status = 'CLOSED',
            closing_expected = $3,
            closing_declared = $4,
            closing_difference = $5,
            closing_difference_id = $6,
            notes = coalesce($7, notes),
            closed_by = $8,
            closed_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $1 AND id = $2 AND status <> 'CLOSED'
      RETURNING id, business_date::text AS "businessDate", status,
                closing_expected::text AS "closingExpected",
                closing_declared::text AS "closingDeclared",
                closing_difference::text AS "closingDifference",
                closed_at AS "closedAt"`,
    [
      input.tenantId, input.vaultDayId, input.closingExpected,
      input.closingDeclared, input.closingDifference,
      input.closingDifferenceId, input.notes, input.actorId
    ]
  );
  return result.rows[0];
}

export async function insertCountLines(
  client: PoolClient,
  input: {
    tenantId: string;
    vaultDayId: string;
    phase: 'OPENING' | 'CLOSING';
    currency: string;
    lines: ReadonlyArray<{
      denominationId: string;
      expectedQuantity: number;
      declaredQuantity: number;
    }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_vault_day_count_lines (
         tenant_id, vault_day_id, phase, denomination_id, currency,
         expected_quantity, declared_quantity, difference_quantity
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        input.tenantId, input.vaultDayId, input.phase, line.denominationId,
        input.currency, line.expectedQuantity, line.declaredQuantity,
        line.declaredQuantity - line.expectedQuantity
      ]
    );
  }
}

export async function countLines(
  client: PoolClient,
  tenantId: string,
  vaultDayId: string
) {
  const result = await client.query(
    `SELECT line.phase, line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue",
            line.expected_quantity AS "expectedQuantity",
            line.declared_quantity AS "declaredQuantity",
            line.difference_quantity AS "differenceQuantity"
       FROM cash_vault_day_count_lines AS line
       JOIN currency_denominations AS denomination
         ON denomination.id = line.denomination_id
      WHERE line.tenant_id = $1 AND line.vault_day_id = $2
      ORDER BY line.phase, denomination.face_value DESC`,
    [tenantId, vaultDayId]
  );
  return result.rows;
}

/**
 * Lo que impide cerrar el día de una bóveda.
 *
 * Cerrar con una caja abierta, un traspaso en camino o una diferencia sin
 * resolver sería declarar un saldo final que todavía puede moverse. Cada
 * cuenta va por separado para poder decir exactamente qué falta en vez de un
 * «hay pendientes» que obliga a buscarlos a mano.
 */
export async function closingBlockers(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  vaultId: string
) {
  const result = await client.query(
    `SELECT
       (SELECT count(*)::int FROM cash_sessions
         WHERE tenant_id = $1 AND branch_id = $2
           AND status NOT IN ('CLOSED', 'CANCELLED')) AS "openSessions",
       (SELECT count(*)::int FROM cash_officer_custodies
         WHERE tenant_id = $1 AND vault_id = $3
           AND status <> 'CLOSED') AS "openCustodies",
       (SELECT count(*)::int FROM cash_fund_deliveries
         WHERE tenant_id = $1 AND branch_id = $2
           AND status = 'PENDING_CONFIRMATION') AS "pendingDeliveries",
       (SELECT count(*)::int FROM cash_transfers
         WHERE tenant_id = $1
           AND (source_branch_id = $2 OR destination_branch_id = $2)
           AND (
             status IN ('REQUESTED', 'APPROVED', 'DISPATCHED')
             OR (status = 'REJECTED' AND dispatched_at IS NOT NULL AND reversed_at IS NULL)
           ))
         AS "pendingTransfers",
       (SELECT count(*)::int FROM cash_reconciliation_differences
         WHERE tenant_id = $1 AND branch_id = $2
           AND status <> ALL($4::text[])) AS "openDifferences"`,
    [tenantId, branchId, vaultId, [...CLOSED_DIFFERENCE_STATUSES]]
  );
  return result.rows[0] as {
    openSessions: number;
    openCustodies: number;
    pendingDeliveries: number;
    pendingTransfers: number;
    openDifferences: number;
  };
}
