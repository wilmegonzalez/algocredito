import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const cashAuditsRepository = repository;

export type CashAuditType = 'CASHIER' | 'OFFICER' | 'VAULT';

export async function audits(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    status?: string;
    auditType?: string;
    custodianUserId?: string;
    operationalDate?: string;
    from?: string;
    to?: string;
    /** Sin página se conserva la lista completa de siempre. */
    limit?: number;
    offset?: number;
  }
) {
  const result = await client.query(
    `SELECT
       audit.id,
       audit.audit_code AS "auditCode",
       audit.audit_type AS "auditType",
       audit.status,
       audit.result,
       audit.branch_id AS "branchId",
       branch.name AS "branchName",
       audit.vault_id AS "vaultId",
       audit.cash_register_id AS "cashRegisterId",
       register.name AS "cashRegisterName",
       audit.cash_session_id AS "cashSessionId",
       audit.custodian_user_id AS "custodianUserId",
       custodian.name AS "custodianName",
       audit.currency,
       audit.operational_date::text AS "operationalDate",
       audit.started_at AS "startedAt",
       audit.declared_at AS "declaredAt",
       audit.resolved_at AS "resolvedAt",
       audit.operations_locked AS "operationsLocked",
       audit.expected_amount::text AS "expectedAmount",
       audit.declared_amount::text AS "declaredAmount",
       audit.difference_amount::text AS "differenceAmount",
       audit.observations,
       audit.evidence_urls AS "evidenceUrls",
       audit.resolution_notes AS "resolutionNotes",
       audit.requested_by AS "requestedByUserId",
       supervisor.name AS "requestedBy",
       audit.declared_by AS "declaredByUserId",
       audit.resolved_by AS "resolvedByUserId",
       audit.difference_id AS "differenceId",
       count(*) OVER()::int AS "totalCount"
     FROM cash_audits AS audit
     JOIN branches AS branch
       ON branch.tenant_id = audit.tenant_id AND branch.id = audit.branch_id
     JOIN users AS supervisor ON supervisor.id = audit.requested_by
     LEFT JOIN users AS custodian ON custodian.id = audit.custodian_user_id
     LEFT JOIN cash_registers AS register
       ON register.tenant_id = audit.tenant_id
      AND register.id = audit.cash_register_id
     WHERE audit.tenant_id = $1
       AND ($2::uuid IS NULL OR audit.branch_id = $2)
       AND ($3::varchar IS NULL OR audit.status = $3)
       AND ($4::varchar IS NULL OR audit.audit_type = $4)
       AND ($5::uuid IS NULL OR audit.custodian_user_id = $5)
       AND ($6::date IS NULL OR audit.operational_date = $6::date)
       AND ($7::date IS NULL OR audit.operational_date >= $7::date)
       AND ($8::date IS NULL OR audit.operational_date <= $8::date)
     ORDER BY audit.started_at DESC, audit.id
     LIMIT $9 OFFSET $10`,
    [
      input.tenantId, input.branchId, input.status ?? null,
      input.auditType ?? null, input.custodianUserId ?? null,
      input.operationalDate ?? null, input.from ?? null, input.to ?? null,
      input.limit ?? null, input.offset ?? 0
    ]
  );
  return result.rows;
}

export async function auditById(
  client: PoolClient,
  tenantId: string,
  auditId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT audit.* FROM cash_audits AS audit
     WHERE audit.tenant_id = $1 AND audit.id = $2
     ${lock ? 'FOR UPDATE OF audit' : ''}`,
    [tenantId, auditId]
  );
  return result.rows[0];
}

export async function createAudit(
  client: PoolClient,
  input: {
    tenantId: string;
    auditCode: string;
    auditType: CashAuditType;
    branchId: string;
    vaultId: string | null;
    cashRegisterId: string | null;
    cashSessionId: string | null;
    custodianUserId: string | null;
    currency: string;
    operationalDate: string;
    actorId: string;
    idempotencyKey: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_audits (
       tenant_id, audit_code, audit_type, status, branch_id, vault_id,
       cash_register_id, cash_session_id, custodian_user_id, currency,
       operational_date, operations_locked, requested_by, idempotency_key
     ) VALUES ($1,$2,$3,'OPEN',$4,$5,$6,$7,$8,$9,$10::date,true,$11,$12)
     RETURNING id, audit_code AS "auditCode", audit_type AS "auditType", status,
               branch_id AS "branchId", vault_id AS "vaultId",
               cash_register_id AS "cashRegisterId",
               custodian_user_id AS "custodianUserId", currency,
               operational_date::text AS "operationalDate",
               started_at AS "startedAt",
               operations_locked AS "operationsLocked"`,
    [
      input.tenantId, input.auditCode, input.auditType, input.branchId,
      input.vaultId, input.cashRegisterId, input.cashSessionId,
      input.custodianUserId, input.currency, input.operationalDate,
      input.actorId, input.idempotencyKey
    ]
  );
  return result.rows[0];
}

export async function insertLines(
  client: PoolClient,
  input: {
    tenantId: string;
    auditId: string;
    currency: string;
    lines: Array<{
      denominationId: string;
      expectedQuantity: number;
      declaredQuantity: number;
    }>;
  }
) {
  for (const line of input.lines) {
    await client.query(
      `INSERT INTO cash_audit_denomination_lines (
         tenant_id, audit_id, denomination_id, currency,
         expected_quantity, declared_quantity, difference_quantity
       ) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        input.tenantId, input.auditId, line.denominationId, input.currency,
        line.expectedQuantity, line.declaredQuantity,
        line.declaredQuantity - line.expectedQuantity
      ]
    );
  }
}

export async function lines(
  client: PoolClient,
  tenantId: string,
  auditId: string
) {
  const result = await client.query(
    `SELECT line.denomination_id AS "denominationId",
            denomination.face_value::text AS "faceValue",
            line.currency, line.expected_quantity AS "expectedQuantity",
            line.declared_quantity AS "declaredQuantity",
            line.difference_quantity AS "differenceQuantity"
     FROM cash_audit_denomination_lines AS line
     JOIN currency_denominations AS denomination
       ON denomination.id = line.denomination_id
     WHERE line.tenant_id = $1 AND line.audit_id = $2
     ORDER BY denomination.face_value DESC`,
    [tenantId, auditId]
  );
  return result.rows;
}

export async function addParticipant(
  client: PoolClient,
  input: {
    tenantId: string;
    auditId: string;
    userId: string;
    participantRole: 'SUPERVISOR' | 'CUSTODIAN' | 'WITNESS';
  }
) {
  await client.query(
    `INSERT INTO cash_audit_participants (
       tenant_id, audit_id, user_id, participant_role
     ) VALUES ($1,$2,$3,$4)
     ON CONFLICT (tenant_id, audit_id, user_id) DO NOTHING`,
    [input.tenantId, input.auditId, input.userId, input.participantRole]
  );
}

export async function participants(
  client: PoolClient,
  tenantId: string,
  auditId: string
) {
  const result = await client.query(
    `SELECT participant.user_id AS "userId", participant.participant_role AS "participantRole",
            participant.accepted_at AS "acceptedAt",
            participant.acceptance_note AS "acceptanceNote",
            member.name
     FROM cash_audit_participants AS participant
     JOIN users AS member ON member.id = participant.user_id
     WHERE participant.tenant_id = $1 AND participant.audit_id = $2
     ORDER BY participant.participant_role, member.name`,
    [tenantId, auditId]
  );
  return result.rows;
}

/**
 * Firma o aceptación del participante. Es un hecho propio: se registra una
 * sola vez y no se edita.
 */
export async function acceptParticipation(
  client: PoolClient,
  input: {
    tenantId: string;
    auditId: string;
    userId: string;
    note: string | null;
  }
) {
  const result = await client.query(
    `UPDATE cash_audit_participants
     SET accepted_at = CURRENT_TIMESTAMP, acceptance_note = $4
     WHERE tenant_id = $1 AND audit_id = $2 AND user_id = $3
       AND accepted_at IS NULL
     RETURNING user_id AS "userId", accepted_at AS "acceptedAt"`,
    [input.tenantId, input.auditId, input.userId, input.note]
  );
  return result.rows[0];
}

export async function declareCount(
  client: PoolClient,
  input: {
    tenantId: string;
    auditId: string;
    actorId: string;
    expectedAmount: string;
    declaredAmount: string;
    differenceAmount: string;
    observations: string | null;
    evidenceUrls: string[];
  }
) {
  const result = await client.query(
    `UPDATE cash_audits
     SET status = 'DECLARED', declared_by = $3, declared_at = CURRENT_TIMESTAMP,
         expected_amount = $4, declared_amount = $5, difference_amount = $6,
         observations = $7, evidence_urls = $8::uuid[]
     WHERE tenant_id = $1 AND id = $2 AND status = 'OPEN'
     RETURNING id, status, expected_amount::text AS "expectedAmount",
               declared_amount::text AS "declaredAmount",
               difference_amount::text AS "differenceAmount",
               declared_at AS "declaredAt"`,
    [
      input.tenantId, input.auditId, input.actorId, input.expectedAmount,
      input.declaredAmount, input.differenceAmount, input.observations,
      input.evidenceUrls
    ]
  );
  return result.rows[0];
}

/**
 * Cierra el arqueo con su resultado y libera el bloqueo. La diferencia, si la
 * hay, ya quedó enviada al flujo de sobrantes y faltantes: aquí solo se
 * referencia, nunca se corrige.
 */
export async function resolveAudit(
  client: PoolClient,
  input: {
    tenantId: string;
    auditId: string;
    actorId: string;
    result: 'APPROVED' | 'OBSERVED' | 'ESCALATED';
    resolutionNotes: string;
    differenceId: string | null;
  }
) {
  const result = await client.query(
    `UPDATE cash_audits
     SET status = 'RESOLVED', result = $4, resolved_by = $3,
         resolved_at = CURRENT_TIMESTAMP, resolution_notes = $5,
         difference_id = COALESCE($6, difference_id),
         operations_locked = false, lock_released_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'DECLARED'
     RETURNING id, status, result, resolved_at AS "resolvedAt",
               operations_locked AS "operationsLocked",
               difference_id AS "differenceId"`,
    [
      input.tenantId, input.auditId, input.actorId, input.result,
      input.resolutionNotes, input.differenceId
    ]
  );
  return result.rows[0];
}

export async function cancelAudit(
  client: PoolClient,
  input: { tenantId: string; auditId: string; actorId: string }
) {
  const result = await client.query(
    // resolved_by solo existe para un arqueo RESUELTO (CHECK 061): quien
    // cancela queda en la bitácora CASH_AUDIT_CANCELLED, no en esta fila.
    `UPDATE cash_audits
     SET status = 'CANCELLED',
         operations_locked = false, lock_released_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'OPEN'
     RETURNING id, status, operations_locked AS "operationsLocked"`,
    [input.tenantId, input.auditId]
  );
  return result.rows[0];
}

/**
 * Bloqueo activo sobre una caja, bóveda o custodio: mientras exista, ninguna
 * operación nueva puede tocar ese objetivo.
 */
/**
 * Candado de la sucursal compartido con los cierres de Caja (195). El arqueo
 * lo toma exclusivo antes de bloquear caja o bóveda; un cierre en curso de esa
 * sucursal termina antes de que el arqueo nazca, y viceversa.
 */
export async function lockScopeForAudit(
  client: PoolClient, tenantId: string, branchId: string
): Promise<void> {
  await client.query(`SELECT cash_audit_scope_lock_195($1,$2,true)`, [tenantId, branchId]);
}

export type CashClosureKind = 'SESSION' | 'CUSTODY' | 'VAULT_DAY';

/**
 * Arqueo activo que impide un cierre. Toma el candado compartido de la
 * sucursal: lo que responde sigue valiendo hasta el COMMIT del cierre.
 */
export async function closureBlocker(
  client: PoolClient,
  input: {
    tenantId: string;
    closure: CashClosureKind;
    branchId: string;
    currency?: string | null;
    cashRegisterId?: string | null;
    cashSessionId?: string | null;
    vaultId?: string | null;
    officerUserId?: string | null;
  }
): Promise<{ auditCode: string; auditType: string; status: string } | null> {
  const result = await client.query(
    `SELECT audit_code AS "auditCode", audit_type AS "auditType", status
       FROM cash_audit_closure_blocker_195($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      input.tenantId, input.closure, input.branchId, input.currency ?? null,
      input.cashRegisterId ?? null, input.cashSessionId ?? null,
      input.vaultId ?? null, input.officerUserId ?? null
    ]
  );
  return result.rows[0] ?? null;
}

export async function lockActive(
  client: PoolClient,
  input: {
    tenantId: string;
    cashRegisterId?: string | null;
    vaultId?: string | null;
    custodianUserId?: string | null;
  }
): Promise<boolean> {
  const result = await client.query(
    `SELECT cash_audit_lock_active_061($1,$2,$3,$4) AS locked`,
    [
      input.tenantId, input.cashRegisterId ?? null,
      input.vaultId ?? null, input.custodianUserId ?? null
    ]
  );
  return result.rows[0].locked === true;
}
