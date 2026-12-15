import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashTransfersRepository = repository;

export type CashTransferType =
  | 'VAULT_TO_OFFICER'
  | 'OFFICER_TO_CASHIER'
  | 'CASHIER_TO_OFFICER'
  | 'OFFICER_TO_VAULT'
  | 'VAULT_TO_VAULT'
  | 'EXTRAORDINARY';

const TRANSFER_COLUMNS = `
       transfer.id,
       transfer.transfer_code AS "transferCode",
       transfer.transfer_type AS "transferType",
       transfer.status,
       transfer.source_branch_id AS "sourceBranchId",
       source_branch.name AS "sourceBranchName",
       transfer.destination_branch_id AS "destinationBranchId",
       destination_branch.name AS "destinationBranchName",
       transfer.source_vault_id AS "sourceVaultId",
       transfer.destination_vault_id AS "destinationVaultId",
       transfer.sender_user_id AS "senderUserId",
       sender.name AS "senderName",
       transfer.receiver_user_id AS "receiverUserId",
       receiver.name AS "receiverName",
       transfer.cash_register_id AS "cashRegisterId",
       transfer.cash_session_id AS "cashSessionId",
       transfer.currency,
       transfer.amount::text AS "amount",
       transfer.confirmed_amount::text AS "confirmedAmount",
       transfer.operational_date::text AS "operationalDate",
       transfer.sequence_code AS "sequenceCode",
       transfer.reason,
       transfer.evidence_urls AS "evidenceUrls",
       transfer.is_extraordinary AS "isExtraordinary",
       CASE WHEN transfer.transfer_type='CASHIER_TO_OFFICER' AND transfer.is_extraordinary THEN EXISTS (
         SELECT 1 FROM audit_logs a WHERE a.tenant_id=transfer.tenant_id AND a.entity_id=transfer.id
           AND a.entity_type='cash-transfer' AND a.action='ACCOUNTING_CASH_HISTORICAL_RECOVERY_REQUESTED'
       ) ELSE false END AS "historicalRecovery",
       transfer.extraordinary_reason AS "extraordinaryReason",
       transfer.requires_approval AS "requiresApproval",
       transfer.requested_by AS "requestedByUserId",
       requester.name AS "requestedBy",
       transfer.requested_at AS "requestedAt",
       transfer.approved_by AS "approvedByUserId",
       transfer.approved_at AS "approvedAt",
       transfer.approval_reason AS "approvalReason",
       transfer.dispatched_by AS "dispatchedByUserId",
       transfer.dispatched_at AS "dispatchedAt",
       transfer.received_by AS "receivedByUserId",
       transfer.received_at AS "receivedAt",
       transfer.reconciled_by AS "reconciledByUserId",
       transfer.reconciled_at AS "reconciledAt",
       transfer.rejection_reason AS "rejectionReason",
       transfer.reversal_of_transfer_id AS "reversalOfTransferId",
       transfer.reversal_reason AS "reversalReason"`;

const TRANSFER_JOINS = `
     FROM cash_transfers AS transfer
     JOIN branches AS source_branch
       ON source_branch.tenant_id = transfer.tenant_id
      AND source_branch.id = transfer.source_branch_id
     JOIN branches AS destination_branch
       ON destination_branch.tenant_id = transfer.tenant_id
      AND destination_branch.id = transfer.destination_branch_id
     JOIN users AS requester ON requester.id = transfer.requested_by
     LEFT JOIN users AS sender ON sender.id = transfer.sender_user_id
     LEFT JOIN users AS receiver ON receiver.id = transfer.receiver_user_id`;

export async function transfers(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    transferType?: string;
    participantUserId?: string;
    operationalDate?: string;
  }
) {
  const result = await client.query(
    `SELECT ${TRANSFER_COLUMNS}
     ${TRANSFER_JOINS}
     WHERE transfer.tenant_id = $1
       AND ($2::uuid IS NULL
            OR transfer.source_branch_id = $2
            OR transfer.destination_branch_id = $2)
       AND ($3::varchar IS NULL OR transfer.status = $3)
       AND ($4::varchar IS NULL OR transfer.transfer_type = $4)
       AND ($5::uuid IS NULL
            OR transfer.sender_user_id = $5
            OR transfer.receiver_user_id = $5)
       AND ($6::date IS NULL OR transfer.operational_date = $6::date)
     ORDER BY transfer.requested_at DESC`,
    [
      input.tenantId, input.branchId, input.status ?? null,
      input.transferType ?? null, input.participantUserId ?? null,
      input.operationalDate ?? null
    ]
  );
  return result.rows;
}

export async function transferById(
  client: PoolClient,
  tenantId: string,
  transferId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT transfer.* FROM cash_transfers AS transfer
     WHERE transfer.tenant_id = $1 AND transfer.id = $2
     ${lock ? 'FOR UPDATE OF transfer' : ''}`,
    [tenantId, transferId]
  );
  return result.rows[0];
}

export async function transferDetail(
  client: PoolClient,
  tenantId: string,
  transferId: string
) {
  const result = await client.query(
    `SELECT ${TRANSFER_COLUMNS}
     ${TRANSFER_JOINS}
     WHERE transfer.tenant_id = $1 AND transfer.id = $2`,
    [tenantId, transferId]
  );
  return result.rows[0];
}

export async function transferByIdempotencyKey(
  client: PoolClient, tenantId: string, actorId: string, key: string
) {
  const result = await client.query(`SELECT ${TRANSFER_COLUMNS} ${TRANSFER_JOINS}
    WHERE transfer.tenant_id=$1 AND transfer.requested_by=$2 AND transfer.idempotency_key=$3`,
  [tenantId, actorId, key]);
  return result.rows[0];
}

export async function createTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    transferCode: string;
    transferType: CashTransferType;
    sourceBranchId: string;
    destinationBranchId: string;
    sourceVaultId: string | null;
    destinationVaultId: string | null;
    senderUserId: string | null;
    receiverUserId: string | null;
    cashRegisterId: string | null;
    cashSessionId: string | null;
    currency: string;
    amount: string;
    operationalDate: string;
    reason: string;
    evidenceUrls: string[];
    isExtraordinary: boolean;
    extraordinaryReason: string | null;
    requiresApproval: boolean;
    actorId: string;
    idempotencyKey: string;
    /** Custodia del oficial que envía o recibe; desde ella se descuenta. */
    custodyId?: string | null;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_transfers (
       tenant_id, transfer_code, transfer_type, status,
       source_branch_id, destination_branch_id, source_vault_id,
       destination_vault_id, sender_user_id, receiver_user_id,
       cash_register_id, cash_session_id, currency, amount, operational_date,
       reason, evidence_urls, is_extraordinary, extraordinary_reason,
       requires_approval, requested_by, idempotency_key, custody_id
     ) VALUES (
       $1,$2,$3,'REQUESTED',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::date,
       $15,$16::uuid[],$17,$18,$19,$20,$21,$22
     )
     ON CONFLICT (tenant_id, requested_by, idempotency_key)
       DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING id, transfer_code AS "transferCode", status, amount::text AS "amount",
               (xmax = 0) AS "inserted"`,
    [
      input.tenantId, input.transferCode, input.transferType,
      input.sourceBranchId, input.destinationBranchId, input.sourceVaultId,
      input.destinationVaultId, input.senderUserId, input.receiverUserId,
      input.cashRegisterId, input.cashSessionId, input.currency, input.amount,
      input.operationalDate, input.reason, input.evidenceUrls,
      input.isExtraordinary, input.extraordinaryReason, input.requiresApproval,
      input.actorId, input.idempotencyKey, input.custodyId ?? null
    ]
  );
  return result.rows[0];
}

/** Fija la custodia del oficial que recibe, en el momento de recibir. */
export async function setTransferCustody(
  client: PoolClient,
  input: { tenantId: string; transferId: string; custodyId: string }
) {
  await client.query(
    `UPDATE cash_transfers SET custody_id = $3
      WHERE tenant_id = $1 AND id = $2 AND custody_id IS NULL`,
    [input.tenantId, input.transferId, input.custodyId]
  );
}

/**
 * Un traspaso rechazado tras despacharse vuelve a quien lo envió. El estado
 * REJECTED es terminal (060); lo que cambia es la constancia de que el
 * efectivo ya no está en tránsito.
 */
export async function markReturnedToSender(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET reversed_by = $3, reversed_at = CURRENT_TIMESTAMP, reversal_reason = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'REJECTED'
       AND dispatched_at IS NOT NULL AND reversed_at IS NULL
     RETURNING id, status, reversal_reason AS "reversalReason"`,
    [input.tenantId, input.transferId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function insertLines(
  client: PoolClient,
  input: {
    tenantId: string;
    transferId: string;
    lineType: 'DISPATCHED' | 'CONFIRMED';
    currency: string;
    lines: Array<{ denominationId: string; quantity: number }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_transfer_denomination_lines (
         tenant_id, transfer_id, line_type, denomination_id, currency, quantity
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        input.tenantId, input.transferId, input.lineType,
        line.denominationId, input.currency, line.quantity
      ]
    );
  }
}

export async function lines(
  client: PoolClient,
  tenantId: string,
  transferId: string,
  lineType?: 'DISPATCHED' | 'CONFIRMED'
) {
  const result = await client.query(
    `SELECT line.line_type AS "lineType",
            line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue",
            line.currency, line.quantity
     FROM cash_transfer_denomination_lines AS line
     JOIN currency_denominations AS denomination
       ON denomination.id = line.denomination_id
     WHERE line.tenant_id = $1 AND line.transfer_id = $2
       AND ($3::varchar IS NULL OR line.line_type = $3)
     ORDER BY denomination.face_value DESC`,
    [tenantId, transferId, lineType ?? null]
  );
  return result.rows;
}

/**
 * Aprobar exige un usuario distinto de quien solicitó; el CHECK de la tabla lo
 * garantiza además de esta condición.
 */
export async function approveTransfer(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'APPROVED', approved_by = $3, approved_at = CURRENT_TIMESTAMP,
         approval_reason = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'REQUESTED'
     RETURNING id, status, approved_by AS "approvedByUserId",
               approved_at AS "approvedAt"`,
    [input.tenantId, input.transferId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function dispatchTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    transferId: string;
    actorId: string;
    sequenceCode: string | null;
    fromStatuses: string[];
  }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'DISPATCHED', dispatched_by = $3,
         dispatched_at = CURRENT_TIMESTAMP,
         sequence_code = COALESCE($4, sequence_code)
     WHERE tenant_id = $1 AND id = $2 AND status = ANY($5::varchar[])
     RETURNING id, status, sequence_code AS "sequenceCode",
               dispatched_at AS "dispatchedAt"`,
    [
      input.tenantId, input.transferId, input.actorId,
      input.sequenceCode, input.fromStatuses
    ]
  );
  return result.rows[0];
}

/**
 * La recepción es el único punto donde el dinero pasa a estar disponible para
 * quien recibe: hasta aquí la transferencia está en tránsito.
 */
export async function receiveTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    transferId: string;
    actorId: string;
    confirmedAmount: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'RECEIVED', received_by = $3, received_at = CURRENT_TIMESTAMP,
         confirmed_amount = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'DISPATCHED'
     RETURNING id, status, confirmed_amount::text AS "confirmedAmount",
               received_at AS "receivedAt"`,
    [input.tenantId, input.transferId, input.actorId, input.confirmedAmount]
  );
  return result.rows[0];
}

export async function reconcileTransfer(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'RECONCILED', reconciled_by = $3,
         reconciled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'RECEIVED'
     RETURNING id, status, reconciled_at AS "reconciledAt"`,
    [input.tenantId, input.transferId, input.actorId]
  );
  return result.rows[0];
}

export async function rejectTransfer(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'REJECTED', rejected_by = $3, rejected_at = CURRENT_TIMESTAMP,
         rejection_reason = $4
     WHERE tenant_id = $1 AND id = $2
       AND status IN ('REQUESTED', 'APPROVED', 'DISPATCHED')
     RETURNING id, status, rejection_reason AS "rejectionReason"`,
    [input.tenantId, input.transferId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function cancelTransfer(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'CANCELLED', cancelled_by = $3,
         cancelled_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status IN ('REQUESTED', 'APPROVED')
     RETURNING id, status`,
    [input.tenantId, input.transferId, input.actorId]
  );
  return result.rows[0];
}

/**
 * Marca la transferencia original como reversada. El reverso es una fila
 * nueva en sentido contrario: el hecho original nunca se borra ni se edita.
 */
export async function markReversed(
  client: PoolClient,
  input: { tenantId: string; transferId: string; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE cash_transfers
     SET status = 'REVERSED', reversed_by = $3, reversed_at = CURRENT_TIMESTAMP,
         reversal_reason = $4
     WHERE tenant_id = $1 AND id = $2 AND status IN ('RECEIVED', 'RECONCILED')
     RETURNING id, status, reversal_reason AS "reversalReason"`,
    [input.tenantId, input.transferId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function linkReversal(
  client: PoolClient,
  input: { tenantId: string; reversalId: string; originalId: string }
) {
  await client.query(
    `UPDATE cash_transfers SET reversal_of_transfer_id = $3
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.reversalId, input.originalId]
  );
}

/**
 * Efectivo en tránsito hacia un receptor: despachado y aún sin confirmar.
 * Nunca cuenta como disponible.
 */
export async function inTransitForReceiver(
  client: PoolClient,
  tenantId: string,
  receiverUserId: string,
  currency: string
): Promise<string> {
  const result = await client.query(
    `SELECT coalesce(sum(amount), 0)::text AS total
     FROM cash_transfers
     WHERE tenant_id = $1 AND receiver_user_id = $2 AND currency = $3
       AND status = 'DISPATCHED'`,
    [tenantId, receiverUserId, currency]
  );
  return result.rows[0].total as string;
}
