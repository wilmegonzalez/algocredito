import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashFundDeliveryRepository = repository;

export async function activeSessionForRegister(
  client: PoolClient,
  tenantId: string,
  registerId: string
) {
  const result = await client.query(
    `SELECT id, responsible_user_id AS "responsibleUserId", status,
            operational_date::text AS "operationalDate", opening_amount::text AS "openingAmount"
     FROM cash_sessions
     WHERE tenant_id = $1 AND cash_register_id = $2
       AND status NOT IN ('CLOSED', 'CANCELLED')
     ORDER BY opened_at DESC LIMIT 1 FOR UPDATE`,
    [tenantId, registerId]
  );
  return result.rows[0];
}

export async function pendingFundingSessionForRegister(
  client: PoolClient,
  tenantId: string,
  registerId: string
) {
  const result = await client.query(
    `SELECT id, opening_amount::text AS "openingAmount"
     FROM cash_sessions
     WHERE tenant_id = $1 AND cash_register_id = $2 AND status = 'PENDING_FUNDING'`,
    [tenantId, registerId]
  );
  return result.rows[0];
}

export async function activateSession(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    openingAmount: string;
    sessionCode?: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = 'OPEN', opening_amount = $3,
         session_code = coalesce($4, session_code),
         last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_FUNDING'
     RETURNING id, status, opening_amount::text AS "openingAmount",
               session_code AS "sessionCode"`,
    [input.tenantId, input.sessionId, input.openingAmount, input.sessionCode ?? null]
  );
  return result.rows[0];
}

export async function pendingDeliveryForSession(
  client: PoolClient,
  tenantId: string,
  cashSessionId: string
) {
  const result = await client.query(
    `SELECT id FROM cash_fund_deliveries
     WHERE tenant_id = $1 AND cash_session_id = $2
       AND status = 'PENDING_CONFIRMATION'`,
    [tenantId, cashSessionId]
  );
  return result.rows[0];
}

/** La entrega que una petición anterior ya creó con esta clave, si existe. */
export async function deliveryByIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  custodyId: string,
  idempotencyKey: string
) {
  const result = await client.query(
    `SELECT id, branch_id AS "branchId", custody_id AS "custodyId",
            cash_session_id AS "cashSessionId",
            cash_register_id AS "cashRegisterId",
            officer_user_id AS "officerUserId",
            cashier_user_id AS "cashierUserId", currency,
            delivery_type AS "deliveryType", direction,
            amount::text AS amount,
            operational_date::text AS "operationalDate",
            delivery_code AS "deliveryCode", reason, status,
            registered_at AS "registeredAt"
       FROM cash_fund_deliveries
      WHERE tenant_id = $1 AND custody_id = $2 AND idempotency_key = $3`,
    [tenantId, custodyId, idempotencyKey]
  );
  return result.rows[0];
}

export async function createDelivery(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    custodyId: string;
    cashSessionId: string;
    cashRegisterId: string;
    officerUserId: string;
    cashierUserId: string;
    currency: string;
    deliveryType: 'OPENING' | 'ADDITIONAL' | 'RETURN';
    direction: 'OFFICER_TO_CASHIER' | 'CASHIER_TO_OFFICER';
    amount: string | number;
    operationalDate: string;
    deliveryCode: string;
    reason: string;
    registeredBy: string;
    idempotencyKey: string;
    lines: Array<{ denominationId: string; currency: string; quantity: number; subtotal: string }>;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_fund_deliveries (
       tenant_id, branch_id, custody_id, cash_session_id, cash_register_id,
       officer_user_id, cashier_user_id, currency, delivery_type, direction,
       amount, operational_date, delivery_code, reason, registered_by,
       idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13,$14,$15,$16)
     ON CONFLICT (tenant_id, custody_id, idempotency_key)
       DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id, branch_id AS "branchId", custody_id AS "custodyId",
               cash_session_id AS "cashSessionId",
               cash_register_id AS "cashRegisterId",
               officer_user_id AS "officerUserId",
               cashier_user_id AS "cashierUserId", currency,
               delivery_type AS "deliveryType", direction,
               amount::text AS amount,
               operational_date::text AS "operationalDate",
               delivery_code AS "deliveryCode", reason, status,
               registered_at AS "registeredAt"`,
    [
      input.tenantId, input.branchId, input.custodyId, input.cashSessionId,
      input.cashRegisterId, input.officerUserId, input.cashierUserId,
      input.currency, input.deliveryType, input.direction, input.amount,
      input.operationalDate, input.deliveryCode, input.reason,
      input.registeredBy, input.idempotencyKey
    ]
  );
  const delivery = result.rows[0];
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_fund_delivery_lines (
         tenant_id, branch_id, delivery_id, denomination_id, currency,
         quantity, subtotal
       ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        input.tenantId, input.branchId, delivery.id, line.denominationId,
        line.currency, line.quantity, line.subtotal
      ]
    );
  }
  return delivery;
}

export async function deliveryById(
  client: PoolClient,
  tenantId: string,
  deliveryId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT delivery.*, officer.name AS officer_name, cashier.name AS cashier_name
     FROM cash_fund_deliveries AS delivery
     JOIN users AS officer ON officer.id = delivery.officer_user_id
     JOIN users AS cashier ON cashier.id = delivery.cashier_user_id
     WHERE delivery.tenant_id = $1 AND delivery.id = $2
     ${lock ? 'FOR UPDATE OF delivery' : ''}`,
    [tenantId, deliveryId]
  );
  return result.rows[0];
}

export async function deliveryLines(
  client: PoolClient,
  tenantId: string,
  deliveryId: string
) {
  const result = await client.query(
    `SELECT line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue", denomination.kind,
            line.quantity, line.subtotal::text AS subtotal
     FROM cash_fund_delivery_lines AS line
     JOIN currency_denominations AS denomination
       ON denomination.id = line.denomination_id
     WHERE line.tenant_id = $1 AND line.delivery_id = $2
     ORDER BY denomination.face_value DESC`,
    [tenantId, deliveryId]
  );
  return result.rows;
}

export async function listDeliveries(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    cashierUserId?: string | null;
    cashSessionId?: string;
  }
) {
  const result = await client.query(
    `SELECT delivery.id, delivery.branch_id AS "branchId",
            branch.name AS "branchName",
            delivery.custody_id AS "custodyId",
            delivery.cash_session_id AS "cashSessionId",
            delivery.cash_register_id AS "cashRegisterId",
            register.name AS "cashRegisterName",
            delivery.officer_user_id AS "officerUserId", officer.name AS "officerName",
            delivery.cashier_user_id AS "cashierUserId", cashier.name AS "cashierName",
            delivery.currency, delivery.delivery_type AS "deliveryType",
            delivery.direction, delivery.amount::text AS amount,
            delivery.delivery_code AS "deliveryCode", delivery.status,
            delivery.reason, delivery.registered_at AS "registeredAt",
            delivery.confirmed_at AS "confirmedAt",
            delivery.rejection_reason AS "rejectionReason"
     FROM cash_fund_deliveries AS delivery
     JOIN branches AS branch
       ON branch.tenant_id = delivery.tenant_id AND branch.id = delivery.branch_id
     JOIN cash_registers AS register
       ON register.tenant_id = delivery.tenant_id AND register.id = delivery.cash_register_id
     JOIN users AS officer ON officer.id = delivery.officer_user_id
     JOIN users AS cashier ON cashier.id = delivery.cashier_user_id
     WHERE delivery.tenant_id = $1
       AND ($2::uuid IS NULL OR delivery.branch_id = $2)
       AND ($3::varchar IS NULL OR delivery.status = $3)
       AND ($4::uuid IS NULL OR delivery.cashier_user_id = $4)
       AND ($5::uuid IS NULL OR delivery.cash_session_id = $5)
     ORDER BY delivery.registered_at DESC
     LIMIT 200`,
    [
      input.tenantId, input.branchId, input.status ?? null,
      input.cashierUserId ?? null, input.cashSessionId ?? null
    ]
  );
  return result.rows;
}

export async function confirmDelivery(
  client: PoolClient,
  input: { tenantId: string; deliveryId: string; actorId: string; amount: string }
) {
  const result = await client.query(
    `UPDATE cash_fund_deliveries
     SET status = 'CONFIRMED', confirmed_by = $3, confirmed_at = CURRENT_TIMESTAMP,
         confirmed_amount = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_CONFIRMATION'
     RETURNING id, status, confirmed_at AS "confirmedAt"`,
    [input.tenantId, input.deliveryId, input.actorId, input.amount]
  );
  return result.rows[0];
}

export async function setDeliverySequenceCode(
  client: PoolClient,
  input: { tenantId: string; deliveryId: string; sequenceCode: string }
) {
  await client.query(
    `UPDATE cash_fund_deliveries SET sequence_code = $3
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.deliveryId, input.sequenceCode]
  );
}

export async function rejectDelivery(
  client: PoolClient,
  input: { tenantId: string; deliveryId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_fund_deliveries
     SET status = 'REJECTED', confirmed_by = $3, confirmed_at = CURRENT_TIMESTAMP,
         rejection_reason = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_CONFIRMATION'
     RETURNING id, status, rejection_reason AS "rejectionReason"`,
    [input.tenantId, input.deliveryId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function cancelDelivery(
  client: PoolClient,
  input: { tenantId: string; deliveryId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE cash_fund_deliveries
     SET status = 'CANCELLED', cancelled_by = $3, cancelled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING_CONFIRMATION'
     RETURNING id, status`,
    [input.tenantId, input.deliveryId, input.actorId]
  );
  return result.rows[0];
}

export async function insertConfirmationLines(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    deliveryId: string;
    lines: Array<{ denominationId: string; currency: string; quantity: number }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_fund_delivery_confirmation_lines (
         tenant_id, branch_id, delivery_id, denomination_id, currency, quantity
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        input.tenantId, input.branchId, input.deliveryId, line.denominationId,
        line.currency, line.quantity
      ]
    );
  }
}
