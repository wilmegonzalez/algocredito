import type { PoolClient } from 'pg';
import { moneyToMinor } from '../../shared/money.js';

/** Misma cantidad física pendiente que exige el cierre definitivo. */
export async function cashHandoffRemaining(client: PoolClient, tenantId: string,
  expected: string, closureId?: string): Promise<bigint> {
  const pending = closureId ? await client.query(
    `SELECT coalesce(sum(CASE WHEN difference_type = 'SHORTAGE' THEN -amount ELSE amount END), 0)::text AS amount
       FROM cash_reconciliation_differences
      WHERE tenant_id = $1 AND closure_id = $2 AND method = 'CASH'
        AND compensation_movement_id IS NULL`, [tenantId, closureId]
  ) : null;
  return moneyToMinor(expected) + moneyToMinor(String(pending?.rows[0]?.amount ?? '0'));
}

/** Conserva la custodia que entregó el fondo, incluso si está en revisión.
 * Solo jornadas anteriores sin origen explícito usan la custodia de su ámbito. */
export async function returnCustodyForSession(client: PoolClient, tenantId: string,
  session: { id: string; branch_id: string; currency: string; opened_by: string }, lock = false) {
  const result = await client.query(
    `SELECT c.*, u.name AS officer_name
       FROM cash_officer_custodies c JOIN users u ON u.id = c.officer_user_id
      WHERE c.tenant_id = $1 AND c.branch_id = $3 AND c.currency = $4
        AND (c.id = (
          SELECT d.custody_id FROM cash_fund_deliveries d
           WHERE d.tenant_id = $1 AND d.cash_session_id = $2
             AND d.direction = 'OFFICER_TO_CASHIER' AND d.delivery_type = 'OPENING'
             AND d.status = 'CONFIRMED' ORDER BY d.registered_at LIMIT 1
        ) OR (
          NOT EXISTS (SELECT 1 FROM cash_fund_deliveries d
           WHERE d.tenant_id = $1 AND d.cash_session_id = $2
             AND d.direction = 'OFFICER_TO_CASHIER' AND d.delivery_type = 'OPENING'
             AND d.status = 'CONFIRMED')
          AND c.status IN ('OPEN', 'REOPENED')
        ))
      ORDER BY (c.officer_user_id = $5) DESC, c.opened_at DESC
      LIMIT 1 ${lock ? 'FOR UPDATE OF c' : ''}`,
    [tenantId, session.id, session.branch_id, session.currency, session.opened_by]
  );
  return result.rows[0];
}

/** Estado de entrega de una jornada; el mismo dato guía la UI y la reapertura. */
export async function sessionHandoffState(client: PoolClient, tenantId: string, sessionId: string) {
  const pending = await client.query(
    `SELECT id, direction, officer_user_id AS "officerUserId",
            cashier_user_id AS "cashierUserId", registered_by AS "registeredByUserId"
       FROM cash_fund_deliveries WHERE tenant_id=$1 AND cash_session_id=$2
        AND status='PENDING_CONFIRMATION' ORDER BY registered_at, id LIMIT 1`,
    [tenantId, sessionId]);
  const state = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM cash_transfers WHERE tenant_id=$1 AND cash_session_id=$2
        AND (status IN ('REQUESTED','APPROVED','DISPATCHED')
          OR (status='REJECTED' AND dispatched_at IS NOT NULL AND reversed_at IS NULL))
     ) AS "pendingTransfer", (
       EXISTS (SELECT 1 FROM cash_fund_deliveries WHERE tenant_id=$1 AND cash_session_id=$2
         AND direction='CASHIER_TO_OFFICER' AND status='CONFIRMED')
       OR EXISTS (SELECT 1 FROM cash_transfers WHERE tenant_id=$1 AND cash_session_id=$2
         AND transfer_type='CASHIER_TO_OFFICER' AND status IN ('RECEIVED','RECONCILED'))
     ) AS "confirmedReturn"`, [tenantId, sessionId]);
  return {
    pendingDelivery: pending.rows[0] ?? null,
    pendingTransfer: Boolean(state.rows[0]?.pendingTransfer),
    confirmedReturn: Boolean(state.rows[0]?.confirmedReturn)
  };
}

/** El expediente es el propio traspaso. Su vinculación excepcional se conserva
 * en la auditoría de alta, dentro de la misma transacción. La constancia del
 * origen contable se incluye en la retención de eventos ACCOUNTING de 147. */
export async function historicalCashRecovery(client: PoolClient, tenantId: string, transferId: string) {
  const { rows: [record] } = await client.query<{
    sessionId: string; originalCustodyId: string; destinationCustodyId: string
  }>(
    `SELECT metadata->>'sessionId' AS "sessionId", metadata->>'originalCustodyId' AS "originalCustodyId",
            metadata->>'destinationCustodyId' AS "destinationCustodyId"
       FROM audit_logs
      WHERE tenant_id=$1 AND entity_id=$2 AND entity_type='cash-transfer'
        AND action='ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED'`,
    [tenantId, transferId]);
  return record;
}
