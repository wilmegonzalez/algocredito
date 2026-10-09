import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { operationalDate } from '../cash/cash.repository.js';
import * as repository from './accounting.repository.js';
import * as journal from './accounting-journal.repository.js';
import { executeManualEntryReversal } from './accounting-journal.service.js';
import {
  manualReversalDecisionSchema,
  manualReversalListSchema,
  manualReversalRejectionSchema,
  reverseManualEntrySchema
} from './accounting.schemas.js';

/**
 * Reverso de asientos manuales con dos personas (SOD-02, 148).
 *
 * Quien pide el reverso de un asiento manual asentado no lo ejecuta: deja una
 * solicitud. Otra persona la aprueba —entonces, en la misma transacción, se
 * ejecuta el reverso canónico (`executeManualEntryReversal` →
 * `reverseAccountingEvent`)— o la rechaza, sin efecto contable. Nadie decide
 * su propia solicitud, tampoco el propietario ni quien combine permisos: la
 * separación es por identidad y la base la exige (CHECK de dos personas).
 * Los reversos que genera el sistema (cobros, desembolsos, Caja) no pasan por
 * aquí. Permisos existentes: pedir y decidir `accounting.journal.post`;
 * consultar `accounting.view`.
 */

function controlled(status: number, code: string, message: string) {
  return { status, code, message };
}

const REQUEST_COLUMNS = `
  solicitud.id, solicitud.manual_entry_id AS "manualEntryId", solicitud.branch_id AS "branchId",
  sucursal.name AS "branchName", solicitud.status, solicitud.reason,
  solicitud.accounting_date::text AS "accountingDate",
  solicitud.requested_by AS "requestedByUserId", solicitante.name AS "requestedBy",
  solicitud.created_at AS "requestedAt",
  solicitud.decided_by AS "decidedByUserId", decisor.name AS "decidedBy",
  solicitud.decided_at AS "decidedAt", solicitud.decision_reason AS "decisionReason",
  solicitud.reversal_journal_entry_id AS "reversalEntryId",
  documento.description AS "entryDescription", documento.accounting_date::text AS "entryDate",
  documento.currency, asiento.entry_number::text AS "entryNumber"`;

const REQUEST_JOINS = `
  FROM accounting_manual_reversal_requests solicitud
  JOIN accounting_manual_entries documento
    ON documento.tenant_id = solicitud.tenant_id AND documento.id = solicitud.manual_entry_id
  JOIN branches sucursal ON sucursal.tenant_id = solicitud.tenant_id AND sucursal.id = solicitud.branch_id
  JOIN users solicitante ON solicitante.id = solicitud.requested_by
  LEFT JOIN users decisor ON decisor.id = solicitud.decided_by
  LEFT JOIN accounting_journal_entries asiento
    ON asiento.tenant_id = documento.tenant_id AND asiento.id = documento.journal_entry_id`;

type ReversalRequestRow = {
  id: string;
  manualEntryId: string;
  branchId: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string;
  accountingDate: string | null;
  requestedByUserId: string;
  decidedByUserId: string | null;
};

async function requestById(client: PoolClient, tenantId: string, requestId: string, lock = false) {
  if (lock) {
    await client.query(
      `SELECT id FROM accounting_manual_reversal_requests WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, requestId]
    );
  }
  const result = await client.query(
    `SELECT ${REQUEST_COLUMNS} ${REQUEST_JOINS} WHERE solicitud.tenant_id = $1 AND solicitud.id = $2`,
    [tenantId, requestId]
  );
  return result.rows[0] as (ReversalRequestRow & Record<string, unknown>) | undefined;
}

/** Quien consulta puede decidirla: no la pidió y sigue pendiente. */
function present(row: ReversalRequestRow & Record<string, unknown>, userId: string) {
  return {
    ...row,
    canDecide: row.status === 'PENDING' && row.requestedByUserId !== userId
  };
}

/** Pide el reverso de un asiento manual asentado. No toca la contabilidad. */
export async function requestManualReversal(req: Request) {
  const auth = authOf(req);
  const manualEntryId = uuid.parse(req.params.manualEntryId);
  const data = reverseManualEntrySchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const entry = await journal.manualEntryById(client, auth.tenantId, manualEntryId, true);
    if (!entry) throw controlled(404, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND', 'Asiento manual no encontrado.');
    assertAuthorizedBranch(req, entry.branchId);
    if (entry.status !== 'POSTED') {
      throw controlled(409, 'ACCOUNTING_MANUAL_ENTRY_NOT_POSTED', 'Solo un asiento asentado se reversa.');
    }
    if (entry.journalStatus === 'REVERSED') {
      throw controlled(409, 'ACCOUNTING_ENTRY_ALREADY_REVERSED', 'Este asiento ya fue reversado.');
    }
    const date = data.accountingDate ?? await operationalDate(client, auth.tenantId);
    if (date < entry.accountingDate) {
      throw controlled(
        422, 'ACCOUNTING_ENTRY_REVERSAL_INVALID',
        'El reverso no puede tener fecha anterior a la del asiento original.'
      );
    }
    // El asiento está bloqueado: dos pedidos a la vez se serializan aquí, y
    // el índice único de solicitud pendiente es la última defensa.
    const pending = await client.query(
      `SELECT 1 FROM accounting_manual_reversal_requests
        WHERE tenant_id = $1 AND manual_entry_id = $2 AND status = 'PENDING'`,
      [auth.tenantId, manualEntryId]
    );
    if (pending.rowCount) {
      throw controlled(409, 'ACCOUNTING_REVERSAL_ALREADY_REQUESTED',
        'Este asiento ya tiene una reversión pendiente de aprobación.');
    }
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO accounting_manual_reversal_requests
         (tenant_id, manual_entry_id, branch_id, requested_by, reason, accounting_date)
       VALUES ($1, $2, $3, $4, $5, $6::date)
       RETURNING id`,
      [auth.tenantId, manualEntryId, entry.branchId, auth.userId, data.reason, data.accountingDate ?? null]
    );
    const requestId = inserted.rows[0]!.id;
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_REVERSAL_REQUESTED',
      'accounting-manual-entry', manualEntryId,
      { requestId, reason: data.reason, accountingDate: data.accountingDate ?? null, journalEntryId: entry.journalEntryId }
    );
    return present((await requestById(client, auth.tenantId, requestId))!, auth.userId);
  });
}

export async function listManualReversalRequests(req: Request) {
  const auth = authOf(req);
  const query = manualReversalListSchema.parse(req.query);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `SELECT ${REQUEST_COLUMNS} ${REQUEST_JOINS}
        WHERE solicitud.tenant_id = $1
          AND ($2::varchar IS NULL OR solicitud.status = $2)
          AND ($3::uuid IS NULL OR solicitud.manual_entry_id = $3)
        ORDER BY solicitud.status = 'PENDING' DESC, solicitud.created_at DESC
        LIMIT 200`,
      [auth.tenantId, query.status ?? null, query.manualEntryId ?? null]
    );
    return (result.rows as Array<ReversalRequestRow & Record<string, unknown>>)
      .map((row) => present(row, auth.userId));
  });
}

export async function manualReversalRequestDetail(req: Request) {
  const auth = authOf(req);
  const requestId = uuid.parse(req.params.requestId);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const row = await requestById(client, auth.tenantId, requestId);
    if (!row) throw controlled(404, 'ACCOUNTING_REVERSAL_REQUEST_NOT_FOUND', 'Solicitud de reversión no encontrada.');
    assertAuthorizedBranch(req, row.branchId);
    return present(row, auth.userId);
  });
}

/** Bloquea la solicitud y comprueba que la decide otra persona. */
async function lockForDecision(client: PoolClient, req: Request, requestId: string) {
  const auth = authOf(req);
  const row = await requestById(client, auth.tenantId, requestId, true);
  if (!row) throw controlled(404, 'ACCOUNTING_REVERSAL_REQUEST_NOT_FOUND', 'Solicitud de reversión no encontrada.');
  assertAuthorizedBranch(req, row.branchId);
  if (row.status !== 'PENDING') {
    throw controlled(409, 'ACCOUNTING_REVERSAL_REQUEST_DECIDED', 'Esta solicitud de reversión ya fue resuelta.');
  }
  // Sin excepción para el propietario: la separación es por persona.
  if (row.requestedByUserId === auth.userId) {
    throw controlled(403, 'ACCOUNTING_REVERSAL_SELF_APPROVAL_FORBIDDEN',
      'No puedes decidir una reversión que tú solicitaste. Debe hacerlo otra persona.');
  }
  return row;
}

/**
 * Aprueba y ejecuta el reverso canónico en la misma transacción: si el
 * reverso no procede (período cerrado, asiento ya reversado), nada queda
 * aprobado y la solicitud sigue pendiente.
 */
export async function approveManualReversal(req: Request) {
  const auth = authOf(req);
  const requestId = uuid.parse(req.params.requestId);
  const data = manualReversalDecisionSchema.parse(req.body ?? {});
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const row = await lockForDecision(client, req, requestId);
    const reversed = await executeManualEntryReversal(client, req, row.manualEntryId, {
      reason: row.reason,
      accountingDate: row.accountingDate ?? undefined
    });
    await client.query(
      `UPDATE accounting_manual_reversal_requests
          SET status = 'APPROVED', decided_by = $3, decided_at = CURRENT_TIMESTAMP,
              decision_reason = $4, reversal_journal_entry_id = $5
        WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
      [auth.tenantId, requestId, auth.userId, data.reason ?? null, reversed.reversalEntryId]
    );
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_REVERSAL_APPROVED',
      'accounting-manual-entry', row.manualEntryId,
      {
        requestId, requestedByUserId: row.requestedByUserId, reason: row.reason,
        decisionReason: data.reason ?? null, reversalEntryId: reversed.reversalEntryId
      }
    );
    return present((await requestById(client, auth.tenantId, requestId))!, auth.userId);
  });
}

/** Rechaza la solicitud. Sin ningún efecto contable. */
export async function rejectManualReversal(req: Request) {
  const auth = authOf(req);
  const requestId = uuid.parse(req.params.requestId);
  const data = manualReversalRejectionSchema.parse(req.body);
  return repository.accountingRepository.withTenant(auth.tenantId, async (client) => {
    const row = await lockForDecision(client, req, requestId);
    await client.query(
      `UPDATE accounting_manual_reversal_requests
          SET status = 'REJECTED', decided_by = $3, decided_at = CURRENT_TIMESTAMP, decision_reason = $4
        WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING'`,
      [auth.tenantId, requestId, auth.userId, data.reason]
    );
    await audit(
      client, auth.tenantId, auth.userId, 'ACCOUNTING_MANUAL_REVERSAL_REJECTED',
      'accounting-manual-entry', row.manualEntryId,
      { requestId, requestedByUserId: row.requestedByUserId, reason: row.reason, decisionReason: data.reason }
    );
    return present((await requestById(client, auth.tenantId, requestId))!, auth.userId);
  });
}
