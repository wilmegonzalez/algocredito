import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { CLOSED_DIFFERENCE_STATUSES } from './cash-differences.repository.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const cashRepository = repository;

export async function operationalDate(
  client: PoolClient,
  tenantId: string
): Promise<string> {
  const result = await client.query(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
       AS "operationalDate"
     FROM organizations AS organization
     WHERE organization.id = $1`,
    [tenantId]
  );
  return result.rows[0].operationalDate;
}

/**
 * Configuración de Caja, siempre acompañada del interruptor del módulo.
 *
 * Con el módulo deshabilitado, `requireSessionForNonPrivileged` se responde
 * en falso pase lo que pase: una empresa que opera solo con Pagos manuales
 * nunca debe encontrarse con que le exigen abrir una jornada.
 */
export async function settings(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT
       organization.cash_module_enabled AS "cashModuleEnabled",
       CASE
         WHEN organization.cash_module_enabled
           THEN cash_settings.require_session_for_non_privileged
         ELSE false
       END AS "requireSessionForNonPrivileged",
       cash_settings.require_review AS "requireReview",
       true AS "ownerDirectClose",
       cash_settings.late_payment_policy AS "latePaymentPolicy",
       cash_settings.updated_at AS "updatedAt"
     FROM cash_settings
     JOIN organizations AS organization ON organization.id = cash_settings.tenant_id
     WHERE cash_settings.tenant_id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

/** ¿La empresa habilitó el módulo de Caja? */
export async function cashModuleEnabled(
  client: PoolClient,
  tenantId: string
): Promise<boolean> {
  const result = await client.query(
    'SELECT cash_module_enabled FROM organizations WHERE id = $1',
    [tenantId]
  );
  return result.rows[0]?.cash_module_enabled === true;
}

export async function updateSettings(
  client: PoolClient,
  input: {
    tenantId: string;
    actorId: string;
    requireSessionForNonPrivileged: boolean;
    requireReview: boolean;
    latePaymentPolicy: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_settings
     SET require_session_for_non_privileged = $3,
         require_review = $4,
         allow_owner_self_approval = false,
         late_payment_policy = $5,
         updated_by = $2
     WHERE tenant_id = $1
     RETURNING
       require_session_for_non_privileged AS "requireSessionForNonPrivileged",
       require_review AS "requireReview",
       true AS "ownerDirectClose",
       late_payment_policy AS "latePaymentPolicy",
       updated_at AS "updatedAt"`,
    [
      input.tenantId,
      input.actorId,
      input.requireSessionForNonPrivileged,
      input.requireReview,
      input.latePaymentPolicy
    ]
  );
  return result.rows[0];
}

export async function paymentMethods(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT
       id,
       code,
       name,
       requires_reference AS "requiresReference",
       requires_evidence AS "requiresEvidence",
       produces_physical_cash AS "producesPhysicalCash",
       requires_bank_reconciliation AS "requiresBankReconciliation",
       allows_deferred_confirmation AS "allowsDeferredConfirmation",
       is_active AS "isActive"
     FROM tenant_payment_methods
     WHERE tenant_id = $1
     ORDER BY code = 'CASH' DESC, name`,
    [tenantId]
  );
  return result.rows;
}

export async function paymentMethod(
  client: PoolClient,
  tenantId: string,
  code: string
) {
  const result = await client.query(
    `SELECT
       code,
       name,
       requires_reference AS "requiresReference",
       requires_evidence AS "requiresEvidence",
       produces_physical_cash AS "producesPhysicalCash",
       requires_bank_reconciliation AS "requiresBankReconciliation",
       allows_deferred_confirmation AS "allowsDeferredConfirmation",
       is_active AS "isActive"
     FROM tenant_payment_methods
     WHERE tenant_id = $1 AND code = $2::payment_method`,
    [tenantId, code]
  );
  return result.rows[0];
}

export async function updatePaymentMethod(
  client: PoolClient,
  input: {
    tenantId: string;
    code: string;
    name: string;
    requiresReference: boolean;
    requiresEvidence: boolean;
    producesPhysicalCash: boolean;
    requiresBankReconciliation: boolean;
    allowsDeferredConfirmation: boolean;
    isActive: boolean;
  }
) {
  const result = await client.query(
    `UPDATE tenant_payment_methods
     SET name = $3,
         requires_reference = $4,
         requires_evidence = $5,
         produces_physical_cash = $6,
         requires_bank_reconciliation = $7,
         allows_deferred_confirmation = $8,
         is_active = $9
     WHERE tenant_id = $1
       AND code = $2::payment_method
     RETURNING
       id,
       code,
       name,
       requires_reference AS "requiresReference",
       requires_evidence AS "requiresEvidence",
       produces_physical_cash AS "producesPhysicalCash",
       requires_bank_reconciliation AS "requiresBankReconciliation",
       allows_deferred_confirmation AS "allowsDeferredConfirmation",
       is_active AS "isActive"`,
    [
      input.tenantId,
      input.code,
      input.name,
      input.requiresReference,
      input.requiresEvidence,
      input.producesPhysicalCash,
      input.requiresBankReconciliation,
      input.allowsDeferredConfirmation,
      input.isActive
    ]
  );
  return result.rows[0];
}

export async function registers(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    includeArchived: boolean;
  }
) {
  const result = await client.query(
    `SELECT
       register.id,
       register.branch_id AS "branchId",
       branch.name AS "branchName",
       register.code,
       register.name,
       register.register_type AS "registerType",
       register.currency,
       register.status,
       register.is_default AS "isDefault",
       register.created_at AS "createdAt",
       register.updated_at AS "updatedAt",
       EXISTS (
         SELECT 1
         FROM cash_sessions AS session
         WHERE session.tenant_id = register.tenant_id
           AND session.cash_register_id = register.id
           AND session.status IN ('OPEN', 'REOPENED')
       ) AS "hasActiveSession",
       EXISTS (
         SELECT 1
         FROM cash_register_assignments AS assignment
         WHERE assignment.tenant_id = register.tenant_id
           AND assignment.cash_register_id = register.id
           AND assignment.status = 'ACTIVE'
       ) AS "hasActiveCashierAssignment"
     FROM cash_registers AS register
     JOIN branches AS branch
       ON branch.tenant_id = register.tenant_id
      AND branch.id = register.branch_id
     WHERE register.tenant_id = $1
       AND ($2::uuid IS NULL OR register.branch_id = $2::uuid)
       AND ($3::boolean OR register.status <> 'ARCHIVED')
     ORDER BY
       branch.is_main DESC,
       branch.name,
       register.is_default DESC,
       register.name`,
    [input.tenantId, input.branchId, input.includeArchived]
  );
  return result.rows;
}

/**
 * Resuelve la caja de una sucursal, creándola si todavía no existe.
 *
 * La posición operativa de un cajero es empresa + sucursal + usuario; la caja
 * es la entidad técnica de la que cuelgan sesiones, movimientos y cuadres.
 * Nadie debería tener que crearla a mano, así que la resuelve PostgreSQL
 * (`ensure_default_cash_register_066`), que además serializa dos aperturas
 * simultáneas para que no nazcan dos cajas gemelas.
 */
export async function ensureDefaultRegister(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    currency?: string | null;
    actorId: string;
  }
): Promise<string> {
  const result = await client.query<{ registerId: string }>(
    `SELECT ensure_default_cash_register_066(
       $1::uuid, $2::uuid, $3::char(3), $4::uuid
     ) AS "registerId"`,
    [input.tenantId, input.branchId, input.currency ?? null, input.actorId]
  );
  return result.rows[0]!.registerId;
}

export async function registerById(
  client: PoolClient,
  tenantId: string,
  registerId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT
       register.*,
       branch.name AS branch_name,
       branch.status AS branch_status,
       branch.archived_at AS branch_archived_at
     FROM cash_registers AS register
     JOIN branches AS branch
       ON branch.tenant_id = register.tenant_id
      AND branch.id = register.branch_id
     WHERE register.tenant_id = $1
       AND register.id = $2
     ${lock ? 'FOR UPDATE OF register' : ''}`,
    [tenantId, registerId]
  );
  return result.rows[0];
}

export async function createRegister(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    code: string;
    name: string;
    registerType: string;
    currency: string;
    isDefault: boolean;
    actorId: string;
  }
) {
  if (input.isDefault) {
    await client.query(
      `UPDATE cash_registers
       SET is_default = false
       WHERE tenant_id = $1
         AND branch_id = $2
         AND currency = $3`,
      [input.tenantId, input.branchId, input.currency]
    );
  }
  const result = await client.query(
    `INSERT INTO cash_registers (
       tenant_id, branch_id, code, name, register_type, currency,
       status, is_default, created_by
     ) VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,$8)
     RETURNING
       id,
       branch_id AS "branchId",
       code,
       name,
       register_type AS "registerType",
       currency,
       status,
       is_default AS "isDefault",
       created_at AS "createdAt"`,
    [
      input.tenantId,
      input.branchId,
      input.code,
      input.name,
      input.registerType,
      input.currency,
      input.isDefault,
      input.actorId
    ]
  );
  return result.rows[0];
}

export async function updateRegister(
  client: PoolClient,
  input: {
    tenantId: string;
    registerId: string;
    code?: string;
    name?: string;
    registerType?: string;
    currency?: string;
    isDefault?: boolean;
  }
) {
  if (input.isDefault) {
    const current = await registerById(
      client,
      input.tenantId,
      input.registerId,
      true
    );
    await client.query(
      `UPDATE cash_registers
       SET is_default = false
       WHERE tenant_id = $1
         AND branch_id = $2
         AND currency = $3
         AND id <> $4`,
      [
        input.tenantId,
        current.branch_id,
        input.currency ?? current.currency,
        input.registerId
      ]
    );
  }
  const result = await client.query(
    `UPDATE cash_registers
     SET code = COALESCE($3, code),
         name = COALESCE($4, name),
         register_type = COALESCE($5, register_type),
         currency = COALESCE($6, currency),
         is_default = COALESCE($7, is_default)
     WHERE tenant_id = $1 AND id = $2
     RETURNING
       id,
       branch_id AS "branchId",
       code,
       name,
       register_type AS "registerType",
       currency,
       status,
       is_default AS "isDefault",
       updated_at AS "updatedAt"`,
    [
      input.tenantId,
      input.registerId,
      input.code ?? null,
      input.name ?? null,
      input.registerType ?? null,
      input.currency ?? null,
      input.isDefault ?? null
    ]
  );
  return result.rows[0];
}

export async function setRegisterStatus(
  client: PoolClient,
  tenantId: string,
  registerId: string,
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
) {
  const result = await client.query(
    `UPDATE cash_registers
     SET status = $3,
         archived_at = CASE
           WHEN $3 = 'ARCHIVED' THEN CURRENT_TIMESTAMP
           ELSE NULL
         END,
         is_default = CASE
           WHEN $3 = 'ARCHIVED' THEN false
           ELSE is_default
         END
     WHERE tenant_id = $1 AND id = $2
     RETURNING
       id,
       branch_id AS "branchId",
       code,
       name,
       register_type AS "registerType",
       currency,
       status,
       is_default AS "isDefault",
       archived_at AS "archivedAt"`,
    [tenantId, registerId, status]
  );
  return result.rows[0];
}

export async function activeRegisterSessions(
  client: PoolClient,
  tenantId: string,
  registerId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_sessions
     WHERE tenant_id = $1
       AND cash_register_id = $2
       AND status IN ('OPEN','REOPENED','SUBMITTED','UNDER_REVIEW','APPROVED')`,
    [tenantId, registerId]
  );
  return result.rows[0].count;
}

export async function sessions(
  client: PoolClient,
  input: {
    tenantId: string;
    page: number;
    limit: number;
    status?: string;
    branchId?: string;
    currency?: string;
    responsibleUserId?: string;
    from?: string;
    to?: string;
    visibleUserId?: string | null;
    includeLatestClosure?: boolean;
  }
) {
  const offset = (input.page - 1) * input.limit;
  const result = await client.query(
    `SELECT
       session.id,
       session.session_code AS "sessionCode",
       session.branch_id AS "branchId",
       branch.name AS "branchName",
       session.cash_register_id AS "cashRegisterId",
       register.name AS "cashRegisterName",
       session.opened_by AS "openedByUserId",
       opener.name AS "openedBy",
       session.responsible_user_id AS "responsibleUserId",
       responsible.name AS "responsibleUser",
       session.currency,
       session.operational_date::text AS "operationalDate",
       session.opening_amount::text AS "openingAmount",
       session.opened_at AS "openedAt",
       session.status,
       session.submitted_at AS "submittedAt",
       session.reviewed_at AS "reviewedAt",
       session.closed_at AS "closedAt",
       session.last_activity_at AS "lastActivityAt",
       ${input.includeLatestClosure ? `closure.status AS "closureStatus", closure.revision AS "closureRevision",
         closure.expected_total::text AS "expectedTotal", closure.declared_total::text AS "declaredTotal",
         closure.difference_total::text AS "differenceTotal",` : ''}
       count(*) OVER()::int AS total
     FROM cash_sessions AS session
     JOIN branches AS branch
       ON branch.tenant_id = session.tenant_id
      AND branch.id = session.branch_id
     JOIN cash_registers AS register
       ON register.tenant_id = session.tenant_id
      AND register.id = session.cash_register_id
     JOIN users AS opener ON opener.id = session.opened_by
     JOIN users AS responsible ON responsible.id = session.responsible_user_id
     ${input.includeLatestClosure ? `LEFT JOIN LATERAL (
       SELECT candidate.status, candidate.revision, candidate.expected_total, candidate.declared_total, candidate.difference_total
       FROM cash_session_closures candidate WHERE candidate.tenant_id=session.tenant_id AND candidate.cash_session_id=session.id
       ORDER BY candidate.revision DESC LIMIT 1
     ) closure ON true` : ''}
     WHERE session.tenant_id = $1
       AND ($2::varchar IS NULL OR session.status = $2)
       AND ($3::uuid IS NULL OR session.branch_id = $3)
       AND ($4::char(3) IS NULL OR session.currency = $4)
       AND ($5::uuid IS NULL OR session.responsible_user_id = $5)
       AND ($6::date IS NULL OR session.operational_date >= $6)
       AND ($7::date IS NULL OR session.operational_date <= $7)
       AND ($8::uuid IS NULL OR session.responsible_user_id = $8)
     ORDER BY session.operational_date DESC, session.opened_at DESC, session.id
     LIMIT $9 OFFSET $10`,
    [
      input.tenantId,
      input.status ?? null,
      input.branchId ?? null,
      input.currency ?? null,
      input.responsibleUserId ?? null,
      input.from ?? null,
      input.to ?? null,
      input.visibleUserId ?? null,
      input.limit,
      offset
    ]
  );
  return result.rows;
}

export async function sessionById(
  client: PoolClient,
  tenantId: string,
  sessionId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT
       session.*,
       session.operational_date::text AS operational_date,
       branch.name AS branch_name,
       register.name AS register_name,
       register.register_type,
       opener.name AS opened_by_name,
       responsible.name AS responsible_name
     FROM cash_sessions AS session
     JOIN branches AS branch
       ON branch.tenant_id = session.tenant_id
      AND branch.id = session.branch_id
     JOIN cash_registers AS register
       ON register.tenant_id = session.tenant_id
      AND register.id = session.cash_register_id
     JOIN users AS opener ON opener.id = session.opened_by
     JOIN users AS responsible ON responsible.id = session.responsible_user_id
     WHERE session.tenant_id = $1 AND session.id = $2
     ${lock ? 'FOR UPDATE OF session' : ''}`,
    [tenantId, sessionId]
  );
  return result.rows[0];
}

export async function openSession(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    registerId: string;
    actorId: string;
    responsibleUserId: string;
    currency: string;
    operationalDate: string;
    openingAmount: number;
    idempotencyKey: string;
    sessionCode: string;
    status?: 'OPEN' | 'PENDING_FUNDING';
  }
) {
  const result = await client.query(
    `INSERT INTO cash_sessions (
       tenant_id, branch_id, cash_register_id, opened_by,
       responsible_user_id, currency, operational_date, opening_amount,
       idempotency_key, session_code, status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11)
     ON CONFLICT (
       tenant_id,
       responsible_user_id,
       idempotency_key
     ) DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING
       id,
       branch_id AS "branchId",
       cash_register_id AS "cashRegisterId",
       opened_by AS "openedByUserId",
       responsible_user_id AS "responsibleUserId",
       currency,
       operational_date::text AS "operationalDate",
       opening_amount::text AS "openingAmount",
       opened_at AS "openedAt",
       session_code AS "sessionCode",
       status,
       (xmax = 0) AS inserted`,
    [
      input.tenantId,
      input.branchId,
      input.registerId,
      input.actorId,
      input.responsibleUserId,
      input.currency,
      input.operationalDate,
      input.openingAmount,
      input.idempotencyKey,
      input.sessionCode,
      input.status ?? 'OPEN'
    ]
  );
  return result.rows[0];
}

export async function eligibleSessions(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    branchId: string;
    currency: string;
  }
) {
  const result = await client.query(
    `SELECT
       session.id,
       session.cash_register_id AS "cashRegisterId",
       register.name AS "cashRegisterName",
       session.branch_id AS "branchId",
       branch.name AS "branchName",
       session.currency,
       session.operational_date::text AS "operationalDate",
       session.status
     FROM cash_sessions AS session
     JOIN cash_registers AS register
       ON register.tenant_id = session.tenant_id
      AND register.id = session.cash_register_id
     JOIN branches AS branch
       ON branch.tenant_id = session.tenant_id
      AND branch.id = session.branch_id
     WHERE session.tenant_id = $1
       AND session.responsible_user_id = $2
       AND session.branch_id = $3
       AND session.currency = $4
       AND session.status IN ('OPEN','REOPENED')
     ORDER BY session.opened_at DESC`,
    [input.tenantId, input.userId, input.branchId, input.currency]
  );
  return result.rows;
}

export async function sessionSummary(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `WITH target AS (
       SELECT *
       FROM cash_sessions
       WHERE tenant_id = $1 AND id = $2
     ),
     payment_totals AS (
       SELECT
         payment.method,
         count(*)::int AS payment_count,
         coalesce(sum(payment.amount), 0)::numeric(18,2) AS amount,
         max(payment.created_at) AS last_operation_at
       FROM payments AS payment
       JOIN target
         ON target.tenant_id = payment.tenant_id
        AND target.id = payment.cash_session_id
       WHERE payment.status = 'CONFIRMED'
       GROUP BY payment.method
     ),
     movement_totals AS (
       SELECT
         coalesce(sum(
           CASE
             WHEN movement.direction = 'INFLOW' THEN movement.amount
             ELSE -movement.amount
           END
         ), 0)::numeric(18,2) AS amount,
         max(movement.created_at) AS last_operation_at
       FROM cash_movements AS movement
       JOIN target
         ON target.tenant_id = movement.tenant_id
        AND target.id = movement.cash_session_id
       WHERE movement.status = 'POSTED'
     ),
     delivery_totals AS (
       /*
        * El efectivo que entra o sale de la gaveta por traspaso de custodia.
        *
        * Durante la jornada el oficial puede entregarle al cajero un fondo
        * adicional, y el cajero puede devolverle el exceso. Las dos cosas mueven
        * billetes reales y las dos quedan ya en el inventario esperado por
        * denominación, así que tienen que mover también el monto esperado: si
        * solo se mueve una de las dos caras, un cuadre honesto —el que declara
        * exactamente lo que hay— sale con un sobrante o un faltante que nadie
        * tiene en la mano.
        *
        * La entrega de apertura queda fuera a propósito: ya está contada en el
        * monto de apertura de la jornada, que es justamente lo que esa entrega
        * fijó al confirmarse.
        */
       SELECT
         coalesce(sum(
           CASE
             WHEN delivery.direction = 'OFFICER_TO_CASHIER' THEN delivery.amount
             ELSE -delivery.amount
           END
         ), 0)::numeric(18,2) AS amount,
         max(delivery.confirmed_at) AS last_operation_at
       FROM cash_fund_deliveries AS delivery
       JOIN target
         ON target.tenant_id = delivery.tenant_id
        AND target.id = delivery.cash_session_id
       WHERE delivery.status = 'CONFIRMED'
         AND delivery.delivery_type <> 'OPENING'
     ),
     transfer_totals AS (
       /*
        * Lo mismo por la vía de las transferencias, que cubren el mismo hecho
        * físico con circuito de aprobación.
        *
        * El momento en que el dinero cambia de manos no es el mismo en cada
        * sentido, y aquí se cuenta exactamente cuando se contó el billete:
        * lo que el cajero entrega sale de la gaveta al despacharse —aunque
        * después el receptor lo rechace por no cuadrar, porque el dinero ya no
        * está en la gaveta—, y lo que el cajero recibe entra al confirmar la
        * recepción, no antes. Una transferencia reversada mantiene su efecto:
        * el reverso es otra transferencia en sentido contrario, con su propio
        * recuento, no un borrado de la primera.
        */
       SELECT
         coalesce(sum(
           CASE
             WHEN transfer.transfer_type = 'OFFICER_TO_CASHIER'
               THEN coalesce(transfer.confirmed_amount, transfer.amount)
             ELSE -transfer.amount
           END
         ), 0)::numeric(18,2) AS amount,
         max(coalesce(transfer.received_at, transfer.dispatched_at))
           AS last_operation_at
       FROM cash_transfers AS transfer
       JOIN target
         ON target.tenant_id = transfer.tenant_id
        AND target.id = transfer.cash_session_id
       WHERE (
               transfer.transfer_type = 'OFFICER_TO_CASHIER'
               AND transfer.status IN ('RECEIVED', 'RECONCILED', 'REVERSED')
             )
          OR (
               transfer.transfer_type = 'CASHIER_TO_OFFICER'
               AND transfer.status IN (
                 'DISPATCHED', 'RECEIVED', 'RECONCILED', 'REJECTED', 'REVERSED'
               )
             )
     ),
     method_lines AS (
       SELECT
         method.code,
         method.name,
         method.requires_reference,
         method.requires_evidence,
         method.produces_physical_cash,
         method.requires_bank_reconciliation,
         coalesce(payment.payment_count, 0)::int AS payment_count,
         (
           coalesce(payment.amount, 0)
           + CASE WHEN method.code = 'CASH'
             THEN target.opening_amount + movement.amount
               + delivery.amount + transfer.amount
             ELSE 0
           END
         )::numeric(18,2) AS expected_amount,
         payment.amount::numeric(18,2) AS payment_amount,
         target.opening_amount,
         movement.amount AS movement_amount,
         (delivery.amount + transfer.amount)::numeric(18,2) AS custody_amount,
         greatest(
           payment.last_operation_at,
           movement.last_operation_at,
           delivery.last_operation_at,
           transfer.last_operation_at
         ) AS last_operation_at
       FROM target
       JOIN tenant_payment_methods AS method
         ON method.tenant_id = target.tenant_id
       LEFT JOIN payment_totals AS payment ON payment.method = method.code
       CROSS JOIN movement_totals AS movement
       CROSS JOIN delivery_totals AS delivery
       CROSS JOIN transfer_totals AS transfer
       WHERE method.is_active = true OR payment.payment_count > 0
     )
     SELECT
       code,
       name,
       requires_reference AS "requiresReference",
       requires_evidence AS "requiresEvidence",
       produces_physical_cash AS "producesPhysicalCash",
       requires_bank_reconciliation AS "requiresBankReconciliation",
       payment_count AS "paymentCount",
       expected_amount::text AS "expectedAmount",
       coalesce(payment_amount, 0)::text AS "paymentAmount",
       opening_amount::text AS "openingAmount",
       movement_amount::text AS "movementAmount",
       CASE WHEN code = 'CASH' THEN custody_amount ELSE 0 END::text
         AS "custodyAmount",
       last_operation_at AS "lastOperationAt"
     FROM method_lines
     ORDER BY code = 'CASH' DESC, name`,
    [tenantId, sessionId]
  );
  return result.rows;
}

export async function sessionPayments(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT
       payment.id,
       payment.receipt_number AS "receiptNumber",
       payment.amount::text,
       payment.currency,
       payment.method,
       payment.payment_channel AS "paymentChannel",
       payment.status,
       payment.operational_date::text AS "operationalDate",
       payment.created_at AS "createdAt",
       payment.cash_link_status AS "cashLinkStatus",
       loan.loan_number AS "loanNumber",
       ${clientNameSql('client')} AS "clientName",
       collector.name AS "collectedBy",
       recorder.name AS "recordedBy"
     FROM payments AS payment
     JOIN loans AS loan
       ON loan.tenant_id = payment.tenant_id
      AND loan.id = payment.loan_id
     JOIN clients AS client
       ON client.tenant_id = loan.tenant_id
      AND client.id = loan.client_id
     JOIN users AS recorder ON recorder.id = payment.recorded_by
     LEFT JOIN users AS collector ON collector.id = payment.collected_by
     WHERE payment.tenant_id = $1
       AND payment.cash_session_id = $2
     ORDER BY payment.created_at DESC, payment.id DESC
     LIMIT 250`,
    [tenantId, sessionId]
  );
  return result.rows;
}

export async function sessionMovements(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT
       movement.id,
       movement.movement_type AS "movementType",
       movement.direction,
       movement.category,
       movement.amount::text,
       movement.currency,
       movement.operational_date::text AS "operationalDate",
       movement.reason,
       movement.evidence_urls AS "evidenceUrls",
       movement.status,
       creator.name AS "createdBy",
       movement.created_at AS "createdAt",
       movement.reversed_at AS "reversedAt",
       reverser.name AS "reversedBy",
       movement.reversal_reason AS "reversalReason"
     FROM cash_movements AS movement
     JOIN users AS creator ON creator.id = movement.created_by
     LEFT JOIN users AS reverser ON reverser.id = movement.reversed_by
     WHERE movement.tenant_id = $1
       AND movement.cash_session_id = $2
     ORDER BY movement.created_at DESC, movement.id DESC`,
    [tenantId, sessionId]
  );
  return result.rows;
}

export async function sessionClosures(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT
       closure.id,
       closure.revision,
       closure.status,
       closure.expected_total::text AS "expectedTotal",
       closure.declared_total::text AS "declaredTotal",
       closure.difference_total::text AS "differenceTotal",
       closure.payment_count AS "paymentCount",
       submitter.name AS "submittedBy",
       closure.submitted_at AS "submittedAt",
       reviewer.name AS "reviewedBy",
       closure.reviewed_at AS "reviewedAt",
       closure.review_reason AS "reviewReason",
       closure.snapshot,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object(
           'id', line.id,
           'method', line.method,
           'expectedAmount', line.expected_amount::text,
           'declaredAmount', line.declared_amount::text,
           'differenceAmount', line.difference_amount::text,
           'reference', line.reference,
           'evidenceUrls', line.evidence_urls,
           'status', line.status
         ) ORDER BY line.method)
         FROM cash_session_closure_lines AS line
         WHERE line.tenant_id = closure.tenant_id
           AND line.closure_id = closure.id
       ), '[]'::jsonb) AS lines,
       coalesce((
         SELECT jsonb_agg(jsonb_build_object(
           'denominationId', line.denomination_id,
           'faceValue', denomination.face_value::text,
           'kind', denomination.kind,
           'expectedQuantity', line.expected_quantity,
           'declaredQuantity', line.declared_quantity,
           'differenceQuantity', line.difference_quantity
         ) ORDER BY denomination.face_value DESC)
         FROM cash_session_closure_denomination_lines AS line
         JOIN currency_denominations AS denomination
           ON denomination.id = line.denomination_id
         WHERE line.tenant_id = closure.tenant_id
           AND line.closure_id = closure.id
       ), '[]'::jsonb) AS "denominationLines"
     FROM cash_session_closures AS closure
     JOIN users AS submitter ON submitter.id = closure.submitted_by
     LEFT JOIN users AS reviewer ON reviewer.id = closure.reviewed_by
     WHERE closure.tenant_id = $1
       AND closure.cash_session_id = $2
     ORDER BY closure.revision DESC`,
    [tenantId, sessionId]
  );
  return result.rows;
}

export async function createMovement(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    sessionId: string;
    movementType: string;
    direction: string;
    category: string;
    amount: number | string;
    currency: string;
    operationalDate: string;
    reason: string;
    evidenceUrls: string[];
    actorId: string;
    idempotencyKey: string;
    bankAccountId?: string | null;
    sequenceCode?: string | null;
    /**
     * Qué hecho de negocio produjo esta salida o entrada.
     *
     * Sin él, la salida de un desembolso es indistinguible de un gasto
     * autorizado salvo por el texto del motivo, y un índice único sobre
     * (origen, identificador) es lo que impide que un doble clic pague dos
     * veces el mismo préstamo.
     */
    sourceType?:
      | 'loan_disbursement'
      | 'loan_disbursement_reversal'
      | 'cash_reconciliation_difference'
      | 'cash_transfer_return'
      /** 163: entrada de un depósito a cuenta de cliente. */
      | 'customer_account_deposit'
      /** 164: salida de un retiro de cuenta de cliente. */
      | 'customer_account_withdrawal'
      | 'account_cash_reversal'
      | 'savings_interest_cash'
      | 'savings_interest_return'
      | null;
    sourceId?: string | null;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_movements (
       tenant_id, branch_id, cash_session_id, movement_type, direction,
       category, amount, currency, operational_date, reason, evidence_urls,
       authorized_by, created_by, idempotency_key, sequence_code,
       source_type, source_id, bank_account_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11::text[],$12,$12,$13,$14,$15,$16,$17)
     ON CONFLICT (tenant_id, cash_session_id, idempotency_key)
     DO UPDATE SET idempotency_key = EXCLUDED.idempotency_key
     RETURNING
       id,
       movement_type AS "movementType",
       direction,
       category,
       amount::text,
       currency,
       operational_date::text AS "operationalDate",
       reason,
       evidence_urls AS "evidenceUrls",
       sequence_code AS "sequenceCode",
       status,
       created_at AS "createdAt",
       (xmax = 0) AS "inserted"`,
    [
      input.tenantId,
      input.branchId,
      input.sessionId,
      input.movementType,
      input.direction,
      input.category,
      input.amount,
      input.currency,
      input.operationalDate,
      input.reason,
      input.evidenceUrls,
      input.actorId,
      input.idempotencyKey,
      input.sequenceCode ?? null,
      input.sourceType ?? null,
      input.sourceId ?? null,
      input.bankAccountId ?? null
    ]
  );
  await client.query(
    `UPDATE cash_sessions
     SET last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.sessionId]
  );
  return result.rows[0];
}

export async function movementById(
  client: PoolClient,
  tenantId: string,
  movementId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT *
     FROM cash_movements
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, movementId]
  );
  return result.rows[0];
}

export async function setMovementSequenceCode(
  client: PoolClient,
  input: { tenantId: string; movementId: string; sequenceCode: string }
) {
  await client.query(
    `UPDATE cash_movements SET sequence_code = $3
      WHERE tenant_id = $1 AND id = $2 AND sequence_code IS NULL`,
    [input.tenantId, input.movementId, input.sequenceCode]
  );
}

/** El movimiento que una petición anterior ya creó con esta clave, si existe. */
export async function movementByIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  sessionId: string,
  idempotencyKey: string
) {
  const result = await client.query(
    `SELECT
       id,
       movement_type AS "movementType",
       direction,
       category,
       amount::text,
       currency,
       operational_date::text AS "operationalDate",
       reason,
       evidence_urls AS "evidenceUrls",
       sequence_code AS "sequenceCode",
       status,
       created_at AS "createdAt",
       bank_account_id AS "bankAccountId",
       (SELECT expense_id FROM accounting_operational_expense_payments expense
         WHERE expense.tenant_id = movement.tenant_id AND expense.cash_movement_id = movement.id
         LIMIT 1) AS "expenseId",
       coalesce((SELECT jsonb_agg(jsonb_build_object('denominationId', denomination_id, 'quantity', quantity)
         ORDER BY denomination_id) FROM cash_movement_denomination_lines line
         WHERE line.tenant_id = movement.tenant_id AND line.movement_id = movement.id), '[]'::jsonb)
         AS "denominationLines"
     FROM cash_movements movement
     WHERE tenant_id = $1 AND cash_session_id = $2 AND idempotency_key = $3`,
    [tenantId, sessionId, idempotencyKey]
  );
  return result.rows[0];
}

export async function reverseMovement(
  client: PoolClient,
  input: {
    tenantId: string;
    movementId: string;
    actorId: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_movements
     SET status = 'REVERSED',
         reversed_at = CURRENT_TIMESTAMP,
         reversed_by = $3,
         reversal_reason = $4
     WHERE tenant_id = $1 AND id = $2 AND status = 'POSTED'
     RETURNING
       id,
       cash_session_id AS "cashSessionId",
       status,
       reversed_at AS "reversedAt",
       reversal_reason AS "reversalReason"`,
    [input.tenantId, input.movementId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function createClosure(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    sessionId: string;
    actorId: string;
    expectedTotal: string;
    declaredTotal: string;
    differenceTotal: string;
    paymentCount: number;
    snapshot: Record<string, unknown>;
    lines: Array<{
      method: string;
      expectedAmount: string;
      declaredAmount: string;
      differenceAmount: string;
      reconciliationAmount: string;
      reference: string | null;
      evidenceUrls: string[];
      status: string;
    }>;
    denominationLines?: Array<{
      denominationId: string;
      currency: string;
      expectedQuantity: number;
      declaredQuantity: number;
      differenceQuantity: number;
    }>;
  }
) {
  const revisionResult = await client.query(
    `SELECT coalesce(max(revision), 0)::int + 1 AS revision
     FROM cash_session_closures
     WHERE tenant_id = $1 AND cash_session_id = $2`,
    [input.tenantId, input.sessionId]
  );
  const revision = revisionResult.rows[0].revision;
  const closureResult = await client.query(
    `INSERT INTO cash_session_closures (
       tenant_id, branch_id, cash_session_id, revision, expected_total,
       declared_total, difference_total, payment_count, submitted_by, snapshot
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)
     RETURNING
       id,
       revision,
       status,
       expected_total::text AS "expectedTotal",
       declared_total::text AS "declaredTotal",
       difference_total::text AS "differenceTotal",
       payment_count AS "paymentCount",
       submitted_at AS "submittedAt"`,
    [
      input.tenantId,
      input.branchId,
      input.sessionId,
      revision,
      input.expectedTotal,
      input.declaredTotal,
      input.differenceTotal,
      input.paymentCount,
      input.actorId,
      JSON.stringify(input.snapshot)
    ]
  );
  const closure = closureResult.rows[0];
  for (const line of input.lines) {
    const lineResult = await client.query(
      `INSERT INTO cash_session_closure_lines (
         tenant_id, branch_id, closure_id, method, expected_amount,
         declared_amount, difference_amount, reference, evidence_urls, status
       ) VALUES ($1,$2,$3,$4::payment_method,$5,$6,$7,$8,$9::text[],$10)
       RETURNING id`,
      [
        input.tenantId,
        input.branchId,
        closure.id,
        line.method,
        line.expectedAmount,
        line.declaredAmount,
        line.differenceAmount,
        line.reference,
        line.evidenceUrls,
        line.status
      ]
    );
    if (line.status !== 'BALANCED') {
      // El expediente de la diferencia nace con todo su contexto operativo:
      // origen, caja, jornada, moneda, fecha, esperado y declarado. La moneda
      // y la fecha se toman de la propia jornada, no del cliente.
      const difference = await client.query(
        `INSERT INTO cash_reconciliation_differences (
           tenant_id, branch_id, origin, closure_id, closure_line_id, method,
           difference_type, amount, explanation, evidence_urls,
           responsible_user_id, status, currency, operational_date,
           cash_session_id, cash_register_id, expected_amount, declared_amount,
           custody_kind
         )
         SELECT $1, $2, 'CASHIER_CLOSURE', $3, $4, $5::payment_method, $6,
                $7::numeric, $8, $9::text[], $10, 'PENDING_EXPLANATION',
                session.currency, session.operational_date, session.id,
                session.cash_register_id, $12::numeric, $13::numeric,
                'CASHIER'
         FROM cash_sessions AS session
         WHERE session.tenant_id = $1 AND session.id = $11
         RETURNING id`,
        [
          input.tenantId,
          input.branchId,
          closure.id,
          lineResult.rows[0].id,
          line.method,
          line.status,
          line.reconciliationAmount,
          input.snapshot.observations ?? null,
          line.evidenceUrls,
          input.snapshot.responsibleUserId,
          input.sessionId,
          line.expectedAmount,
          line.declaredAmount
        ]
      );
      // El expediente del efectivo lleva el conteo por denominación: de ahí
      // se deduce después qué billetes compensan el faltante o el sobrante.
      if (line.method === 'CASH' && input.denominationLines?.length) {
        const differenceId = difference.rows[0]?.id;
        for (const count of input.denominationLines) {
          if (count.declaredQuantity === count.expectedQuantity) continue;
          await client.query(
            `INSERT INTO cash_difference_denomination_lines (
               tenant_id, difference_id, denomination_id, currency,
               expected_quantity, declared_quantity, difference_quantity
             ) VALUES ($1,$2,$3,$4,$5,$6,$7)
             ON CONFLICT (tenant_id, difference_id, denomination_id) DO NOTHING`,
            [
              input.tenantId, differenceId, count.denominationId, count.currency,
              count.expectedQuantity, count.declaredQuantity, count.differenceQuantity
            ]
          );
        }
      }
    }
  }
  for (const line of input.denominationLines ?? []) {
    await client.query(
      `INSERT INTO cash_session_closure_denomination_lines (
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
    `UPDATE cash_sessions
     SET status = 'SUBMITTED',
         submitted_at = CURRENT_TIMESTAMP,
         last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.sessionId]
  );
  return closure;
}

export async function currentClosureForUpdate(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  const result = await client.query(
    `SELECT *
     FROM cash_session_closures
     WHERE tenant_id = $1 AND cash_session_id = $2
     ORDER BY revision DESC
     LIMIT 1
     FOR UPDATE`,
    [tenantId, sessionId]
  );
  return result.rows[0];
}

export async function markUnderReview(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    closureId: string;
    actorId: string;
    reason: string;
  }
) {
  await client.query(
    `UPDATE cash_session_closures
     SET status = 'UNDER_REVIEW',
         reviewed_by = $4,
         reviewed_at = CURRENT_TIMESTAMP,
         review_reason = $5
     WHERE tenant_id = $1 AND id = $2 AND cash_session_id = $3`,
    [
      input.tenantId,
      input.closureId,
      input.sessionId,
      input.actorId,
      input.reason
    ]
  );
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = 'UNDER_REVIEW',
         reviewed_by = $3,
         reviewed_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reviewed_at AS "reviewedAt"`,
    [input.tenantId, input.sessionId, input.actorId]
  );
  return result.rows[0];
}

export async function decideClosure(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    closureId: string;
    actorId: string;
    decision: 'APPROVE' | 'REJECT';
    reason: string;
  }
) {
  const closureStatus = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const sessionStatus = closureStatus;
  await client.query(
    `UPDATE cash_session_closures
     SET status = $4,
         reviewed_by = $5,
         reviewed_at = CURRENT_TIMESTAMP,
         review_reason = $6
     WHERE tenant_id = $1 AND id = $2 AND cash_session_id = $3`,
    [
      input.tenantId,
      input.closureId,
      input.sessionId,
      closureStatus,
      input.actorId,
      input.reason
    ]
  );
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = $3::varchar,
         reviewed_by = $4,
         reviewed_at = CURRENT_TIMESTAMP,
         rejection_reason = CASE
           WHEN $3::varchar = 'REJECTED'::varchar THEN $5
           ELSE NULL
         END
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reviewed_at AS "reviewedAt"`,
    [
      input.tenantId,
      input.sessionId,
      sessionStatus,
      input.actorId,
      input.reason
    ]
  );
  return result.rows[0];
}

export async function closeSession(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = 'CLOSED',
         closed_at = CURRENT_TIMESTAMP,
         closing_reason = $3
     WHERE tenant_id = $1 AND id = $2 AND status = 'APPROVED'
     RETURNING id, status, closed_at AS "closedAt"`,
    [input.tenantId, input.sessionId, input.reason]
  );
  return result.rows[0];
}

/**
 * Un propietario no se autoaprueba. Su propia declaración se conserva y la
 * jornada se cierra directamente; cualquier diferencia sigue visible en la
 * conciliación y en auditoría, sin dejar bloqueado al negocio de una persona.
 */
export async function closeOwnerSession(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    closureId: string;
    reason: string;
  }
) {
  await client.query(
    `UPDATE cash_session_closures
     SET status = CASE
       WHEN status = 'APPROVED' THEN status
       ELSE 'CLOSED_DIRECT'
     END,
         review_reason = CASE
           WHEN status = 'APPROVED' THEN review_reason
           ELSE $4
         END
     WHERE tenant_id = $1
       AND id = $2
       AND cash_session_id = $3
       AND status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED')`,
    [input.tenantId, input.closureId, input.sessionId, input.reason]
  );
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = 'CLOSED',
         closed_at = CURRENT_TIMESTAMP,
         closing_reason = $3,
         last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1
       AND id = $2
       AND status IN ('SUBMITTED', 'UNDER_REVIEW', 'APPROVED')
     RETURNING id, status, closed_at AS "closedAt"`,
    [input.tenantId, input.sessionId, input.reason]
  );
  return result.rows[0];
}

export async function reopenSession(
  client: PoolClient,
  input: {
    tenantId: string;
    sessionId: string;
    actorId: string;
    reason: string;
  }
) {
  await client.query(
    `UPDATE cash_session_closures
     SET status = CASE
       WHEN status IN ('SUBMITTED','UNDER_REVIEW','REJECTED') THEN 'SUPERSEDED'
       ELSE status
     END
     WHERE tenant_id = $1
       AND cash_session_id = $2
       AND revision = (
         SELECT max(revision)
         FROM cash_session_closures
         WHERE tenant_id = $1 AND cash_session_id = $2
       )`,
    [input.tenantId, input.sessionId]
  );
  const result = await client.query(
    `UPDATE cash_sessions
     SET status = 'REOPENED',
         reopened_at = CURRENT_TIMESTAMP,
         reopened_by = $3,
         reopen_reason = $4,
         submitted_at = NULL,
         reviewed_by = NULL,
         reviewed_at = NULL,
         rejection_reason = NULL,
         closed_at = NULL
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, status, reopened_at AS "reopenedAt"`,
    [input.tenantId, input.sessionId, input.actorId, input.reason]
  );
  return result.rows[0];
}

export async function pendingDifferences(
  client: PoolClient,
  tenantId: string,
  closureId: string
): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS count
     FROM cash_reconciliation_differences
     WHERE tenant_id = $1
       AND closure_id = $2
       AND status IN ('PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED',
                      'APPROVED', 'ESCALATED', 'PENDING')`,
    [tenantId, closureId]
  );
  return result.rows[0].count;
}

/**
 * Aprobar el cierre con excepción decide la diferencia, no la hace
 * desaparecer: queda en APPROVED con revisor y motivo, y todavía debe
 * cerrarse formalmente con su registro compensatorio.
 */
export async function resolveDifferencesAsException(
  client: PoolClient,
  input: {
    tenantId: string;
    closureId: string;
    actorId: string;
    resolution: string;
  }
): Promise<{ id: string; previousStatus: string }[]> {
  const result = await client.query(
    `UPDATE cash_reconciliation_differences AS difference
     SET status = 'APPROVED',
         decision = 'APPROVED',
         reviewer_user_id = $3,
         review_started_at = coalesce(difference.review_started_at, CURRENT_TIMESTAMP),
         decided_at = CURRENT_TIMESTAMP,
         decision_notes = $4,
         resolution = $4,
         updated_at = CURRENT_TIMESTAMP
     WHERE difference.tenant_id = $1
       AND difference.closure_id = $2
       AND difference.status IN ('PENDING_EXPLANATION', 'UNDER_REVIEW',
                                 'JUSTIFIED', 'PENDING')
     RETURNING difference.id, difference.status AS "previousStatus"`,
    [input.tenantId, input.closureId, input.actorId, input.resolution]
  );
  return result.rows;
}

export async function activeMember(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT
       membership.user_id AS id,
       account.name,
       role.code AS "roleCode"
     FROM memberships AS membership
     JOIN users AS account
       ON account.id = membership.user_id
      AND account.is_active = true
     JOIN roles AS role
       ON role.tenant_id = membership.tenant_id
      AND role.id = membership.role_id
     WHERE membership.tenant_id = $1
       AND membership.user_id = $2
       AND membership.is_active = true`,
    [tenantId, userId]
  );
  return result.rows[0];
}

export async function dailySummary(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    operationalDate: string;
  }
) {
  const result = await client.query(
    `WITH payments_base AS (
       SELECT
         payment.collection_branch_id AS branch_id,
         payment.currency,
         payment.method,
         payment.collected_by,
         payment.cash_session_id,
         payment.cash_link_status,
         payment.amount
       FROM payments AS payment
       WHERE payment.tenant_id = $1
         AND payment.operational_date = $3::date
         AND payment.status = 'CONFIRMED'
         AND ($2::uuid IS NULL OR payment.collection_branch_id = $2)
     ),
     grouped AS (
       SELECT
         currency,
         coalesce(sum(amount), 0)::numeric(18,2) AS total,
         count(*)::int AS payment_count,
         count(*) FILTER (WHERE cash_session_id IS NULL)::int
           AS payments_without_session,
         count(*) FILTER (WHERE cash_link_status = 'LATE_ADJUSTMENT')::int
           AS late_payments
       FROM payments_base
       GROUP BY currency
     ),
     session_counts AS (
       SELECT
         currency,
         count(*) FILTER (WHERE status IN ('OPEN','REOPENED'))::int
           AS open_sessions,
         count(*) FILTER (
           WHERE status IN ('SUBMITTED','UNDER_REVIEW','APPROVED','REJECTED')
         )::int AS pending_sessions
       FROM cash_sessions
       WHERE tenant_id = $1
         AND operational_date = $3::date
         AND ($2::uuid IS NULL OR branch_id = $2)
       GROUP BY currency
     ),
     difference_totals AS (
       SELECT
         difference.currency,
         count(*)::int AS pending_differences,
         count(*) FILTER (WHERE difference.difference_type IN ('EVIDENCE_PENDING','DEPOSIT_PENDING'))::int
           AS pending_deposits,
         coalesce(sum(CASE WHEN difference.difference_type = 'SHORTAGE'
           THEN difference.amount ELSE 0 END),0)::numeric(18,2) AS shortages,
         coalesce(sum(CASE WHEN difference.difference_type = 'OVERAGE'
           THEN difference.amount ELSE 0 END),0)::numeric(18,2) AS overages
       FROM cash_reconciliation_differences AS difference
       WHERE difference.tenant_id = $1
         AND difference.operational_date = $3::date
         AND NOT (difference.status = ANY($4::varchar[]))
         AND ($2::uuid IS NULL OR difference.branch_id = $2)
       GROUP BY difference.currency
     ),
     adjustment_totals AS (
       SELECT payment.currency, count(*)::int AS reversals
       FROM payments payment
       JOIN organizations organization ON organization.id = payment.tenant_id
       WHERE payment.tenant_id = $1 AND payment.status = 'VOIDED'
         AND (payment.voided_at AT TIME ZONE organization.timezone)::date = $3::date
         AND ($2::uuid IS NULL OR payment.collection_branch_id = $2)
       GROUP BY payment.currency
     ),
     currencies AS (
       SELECT currency FROM grouped
       UNION SELECT currency FROM session_counts
       UNION SELECT currency FROM difference_totals
       UNION SELECT currency FROM adjustment_totals
     )
     SELECT
       currency.currency,
       coalesce(grouped.total, 0)::text AS total,
       coalesce(grouped.payment_count, 0)::int AS "paymentCount",
       coalesce(grouped.payments_without_session, 0)::int
         AS "paymentsWithoutSession",
       coalesce(grouped.late_payments, 0)::int AS "latePayments",
       coalesce(session.open_sessions, 0)::int AS "openSessions",
       coalesce(session.pending_sessions, 0)::int AS "pendingSessions",
       coalesce(difference.pending_differences, 0)::int
         AS "pendingDifferences",
       coalesce(difference.pending_deposits, 0)::int AS "pendingDeposits",
       coalesce(difference.shortages, 0)::text AS shortages,
       coalesce(difference.overages, 0)::text AS overages,
       coalesce(adjustment.reversals, 0)::int AS reversals
     FROM currencies AS currency
     LEFT JOIN grouped ON grouped.currency = currency.currency
     LEFT JOIN session_counts AS session ON session.currency = currency.currency
     LEFT JOIN difference_totals AS difference
       ON difference.currency = currency.currency
     LEFT JOIN adjustment_totals AS adjustment
       ON adjustment.currency = currency.currency
     ORDER BY currency.currency`,
    [input.tenantId, input.branchId, input.operationalDate, [...CLOSED_DIFFERENCE_STATUSES]]
  );
  return result.rows;
}

export async function dailyBreakdown(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    operationalDate: string;
  }
) {
  const result = await client.query(
    `WITH payments_base AS (
       SELECT
         payment.collection_branch_id,
         payment.cash_register_id,
         payment.collected_by,
         payment.method,
         payment.payment_channel,
         payment.currency,
         payment.amount
       FROM payments AS payment
       WHERE payment.tenant_id = $1
         AND payment.operational_date = $3::date
         AND payment.status = 'CONFIRMED'
         AND ($2::uuid IS NULL OR payment.collection_branch_id = $2::uuid)
     ),
     breakdown AS (
       SELECT
         'BRANCH'::text AS dimension,
         coalesce(branch.id::text, 'UNASSIGNED') AS key,
         coalesce(branch.name, 'Sin sucursal registrada') AS name,
         payment.currency,
         count(*)::int AS payment_count,
         sum(payment.amount)::numeric(18,2) AS total
       FROM payments_base AS payment
       LEFT JOIN branches AS branch
         ON branch.tenant_id = $1
        AND branch.id = payment.collection_branch_id
       GROUP BY branch.id, branch.name, payment.currency

       UNION ALL

       SELECT
         'USER'::text AS dimension,
         coalesce(account.id::text, 'UNASSIGNED') AS key,
         coalesce(account.name, 'Sin atribuir') AS name,
         payment.currency,
         count(*)::int AS payment_count,
         sum(payment.amount)::numeric(18,2) AS total
       FROM payments_base AS payment
       LEFT JOIN users AS account
         ON account.id = payment.collected_by
       GROUP BY account.id, account.name, payment.currency

       UNION ALL

       SELECT
         'METHOD'::text AS dimension,
         payment.method::text AS key,
         coalesce(method.name, payment.method::text) AS name,
         payment.currency,
         count(*)::int AS payment_count,
         sum(payment.amount)::numeric(18,2) AS total
       FROM payments_base AS payment
       LEFT JOIN tenant_payment_methods AS method
         ON method.tenant_id = $1
        AND method.code = payment.method
       GROUP BY payment.method, method.name, payment.currency

       UNION ALL

       SELECT
         'REGISTER'::text AS dimension,
         coalesce(register.id::text, 'UNLINKED') AS key,
         coalesce(register.name, 'Sin caja vinculada') AS name,
         payment.currency,
         count(*)::int AS payment_count,
         sum(payment.amount)::numeric(18,2) AS total
       FROM payments_base AS payment
       LEFT JOIN cash_registers AS register
         ON register.tenant_id = $1
        AND register.id = payment.cash_register_id
       GROUP BY register.id, register.name, payment.currency

       UNION ALL

       SELECT
         'CHANNEL'::text AS dimension,
         coalesce(payment.payment_channel, 'OTHER')::text AS key,
         CASE coalesce(payment.payment_channel, 'OTHER')
           WHEN 'IN_PERSON' THEN 'Presencial'
           WHEN 'BANK' THEN 'Banco'
           WHEN 'CARD_NETWORK' THEN 'Red de tarjetas'
           WHEN 'CHECK' THEN 'Cheque'
           WHEN 'DIGITAL' THEN 'Digital'
           ELSE 'Otro'
         END AS name,
         payment.currency,
         count(*)::int AS payment_count,
         sum(payment.amount)::numeric(18,2) AS total
       FROM payments_base AS payment
       GROUP BY payment.payment_channel, payment.currency
     )
     SELECT
       dimension,
       key,
       name,
       currency,
       payment_count AS "paymentCount",
       total::text AS total
     FROM breakdown
     ORDER BY dimension, total DESC, name`,
    [input.tenantId, input.branchId, input.operationalDate]
  );
  return result.rows;
}

export async function createPostClosureAdjustment(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string;
    sessionId: string;
    paymentId: string;
    type: 'LATE_PAYMENT' | 'PAYMENT_REVERSAL';
    direction: 'INFLOW' | 'OUTFLOW';
    amount: string | number;
    currency: string;
    operationalDate: string;
    reason: string;
  }
) {
  const result = await client.query(
    `INSERT INTO cash_post_closure_adjustments (
       tenant_id, branch_id, cash_session_id, payment_id, adjustment_type,
       effect_direction, amount, currency, operational_date, reason
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10)
     ON CONFLICT (tenant_id, payment_id, adjustment_type)
     DO UPDATE SET payment_id = EXCLUDED.payment_id
     RETURNING id, status`,
    [
      input.tenantId,
      input.branchId,
      input.sessionId,
      input.paymentId,
      input.type,
      input.direction,
      input.amount,
      input.currency,
      input.operationalDate,
      input.reason
    ]
  );
  return result.rows[0];
}

export async function touchSession(
  client: PoolClient,
  tenantId: string,
  sessionId: string
) {
  await client.query(
    `UPDATE cash_sessions
     SET last_activity_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2`,
    [tenantId, sessionId]
  );
}

/**
 * Tipo operativo explícito del usuario (General/Cajero/Oficial de caja),
 * nunca inferido de rol o permisos. Solo lo cambian las acciones de
 * asignar/retirar cajero u oficial, nunca la edición de roles.
 */
export async function setMembershipOperationalType(
  client: PoolClient,
  input: { tenantId: string; userId: string; operationalType: 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' }
) {
  await client.query(
    `UPDATE memberships SET operational_type = $3
     WHERE tenant_id = $1 AND user_id = $2`,
    [input.tenantId, input.userId, input.operationalType]
  );
}

export async function setPaymentCashSequenceCode(
  client: PoolClient,
  input: { tenantId: string; paymentId: string; sequenceCode: string }
) {
  await client.query(
    `UPDATE payments SET cash_sequence_code = $3
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.paymentId, input.sequenceCode]
  );
}
