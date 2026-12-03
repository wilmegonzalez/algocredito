import type { PoolClient } from 'pg';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * Hechos de Caja y de la agenda que esperan acción, con nombre y ruta.
 *
 * Complementa a `work-inbox.repository` (cartera) y `approvals.repository`
 * (aprobaciones): aquí solo va lo que ninguno de los dos lista todavía.
 * Nada se guarda: cada fila es una lectura de la tabla de dominio que la
 * origina, y desaparece sola cuando el hecho se resuelve.
 */

export type CashTaskScope = {
  tenantId: string;
  branchIds: string[];
  userId: string;
  operationalDate: string;
  limit: number;
};

export interface CashTaskRow {
  id: string;
  code: string;
  reference: string;
  actorName: string | null;
  branchId: string | null;
  branchName: string | null;
  amount: string | null;
  currency: string | null;
  referenceDate: string | null;
  status: string;
}

const params = (scope: CashTaskScope) => [scope.tenantId, scope.branchIds, scope.userId, scope.operationalDate, scope.limit];

/*
 * Cada consulta recibe los mismos cinco parámetros aunque no use todos:
 * así el alcance se lee igual en todas. PostgreSQL exige conocer el tipo de
 * cada uno, de modo que los no usados se anclan con una condición vacía.
 */
const ANCHOR = `AND $2::uuid[] IS NOT NULL AND $3::uuid IS NOT NULL AND $4::date IS NOT NULL`;

/** Entregas de efectivo que el cajero autenticado tiene que confirmar. */
export async function deliveriesToConfirm(client: PoolClient, scope: CashTaskScope): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT delivery.id, 'CASH_DELIVERY_TO_CONFIRM' AS code,
            delivery.delivery_code AS reference,
            officer.name AS "actorName",
            delivery.branch_id AS "branchId", branch.name AS "branchName",
            delivery.amount::text AS amount, delivery.currency,
            delivery.operational_date::text AS "referenceDate",
            delivery.status
     FROM cash_fund_deliveries delivery
     JOIN branches branch ON branch.tenant_id = delivery.tenant_id AND branch.id = delivery.branch_id
     LEFT JOIN users officer ON officer.id = delivery.officer_user_id
     WHERE delivery.tenant_id = $1
       AND delivery.cashier_user_id = $3
       AND delivery.direction = 'OFFICER_TO_CASHIER'
       AND delivery.status = 'PENDING_CONFIRMATION'
       ${ANCHOR}
     ORDER BY delivery.registered_at
     LIMIT $5`,
    params(scope)
  );
  return result.rows;
}

/** Devoluciones de efectivo que el oficial autenticado tiene que confirmar. */
export async function returnsToConfirm(client: PoolClient, scope: CashTaskScope): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT delivery.id, 'CASH_RETURN_TO_CONFIRM' AS code,
            delivery.delivery_code AS reference,
            cashier.name AS "actorName",
            delivery.branch_id AS "branchId", branch.name AS "branchName",
            delivery.amount::text AS amount, delivery.currency,
            delivery.operational_date::text AS "referenceDate",
            delivery.status
     FROM cash_fund_deliveries delivery
     JOIN branches branch ON branch.tenant_id = delivery.tenant_id AND branch.id = delivery.branch_id
     LEFT JOIN users cashier ON cashier.id = delivery.cashier_user_id
     WHERE delivery.tenant_id = $1
       AND delivery.officer_user_id = $3
       AND delivery.direction = 'CASHIER_TO_OFFICER'
       AND delivery.status = 'PENDING_CONFIRMATION'
       ${ANCHOR}
     ORDER BY delivery.registered_at
     LIMIT $5`,
    params(scope)
  );
  return result.rows;
}

/**
 * Jornadas propias que piden cierre: abiertas de un día anterior o con el
 * cierre rechazado.
 */
export async function ownSessionsToClose(client: PoolClient, scope: CashTaskScope): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT session.id, 'CASH_SESSION_TO_CLOSE' AS code,
            session.session_code AS reference,
            register.name AS "actorName",
            session.branch_id AS "branchId", branch.name AS "branchName",
            NULL::text AS amount, session.currency,
            session.operational_date::text AS "referenceDate",
            session.status
     FROM cash_sessions session
     JOIN branches branch ON branch.tenant_id = session.tenant_id AND branch.id = session.branch_id
     JOIN cash_registers register ON register.tenant_id = session.tenant_id AND register.id = session.cash_register_id
     WHERE session.tenant_id = $1
       AND session.responsible_user_id = $3
       AND (
         (session.status IN ('OPEN', 'REOPENED') AND session.operational_date < $4::date)
         OR session.status = 'REJECTED'
       )
       ${ANCHOR}
     ORDER BY session.operational_date
     LIMIT $5`,
    params(scope)
  );
  return result.rows;
}

/** Cierres de caja que esperan revisión del oficial (alcance de sucursal). */
export async function sessionsToReview(client: PoolClient, scope: CashTaskScope): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT session.id, 'CASH_SESSION_TO_REVIEW' AS code,
            register.name AS reference,
            responsible.name AS "actorName",
            session.branch_id AS "branchId", branch.name AS "branchName",
            NULL::text AS amount, session.currency,
            session.operational_date::text AS "referenceDate",
            session.status
     FROM cash_sessions session
     JOIN branches branch ON branch.tenant_id = session.tenant_id AND branch.id = session.branch_id
     JOIN cash_registers register ON register.tenant_id = session.tenant_id AND register.id = session.cash_register_id
     JOIN users responsible ON responsible.id = session.responsible_user_id
     WHERE session.tenant_id = $1
       AND session.status IN ('SUBMITTED', 'UNDER_REVIEW')
       AND (cardinality($2::uuid[]) = 0 OR session.branch_id = ANY($2::uuid[]))
       ${ANCHOR}
     ORDER BY session.submitted_at NULLS LAST, session.operational_date
     LIMIT $5`,
    params(scope)
  );
  return result.rows;
}

/** Jornadas aprobadas que falta cerrar. */
export async function sessionsToClose(client: PoolClient, scope: CashTaskScope): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT session.id, 'CASH_SESSION_APPROVED' AS code,
            register.name AS reference,
            responsible.name AS "actorName",
            session.branch_id AS "branchId", branch.name AS "branchName",
            NULL::text AS amount, session.currency,
            session.operational_date::text AS "referenceDate",
            session.status
     FROM cash_sessions session
     JOIN branches branch ON branch.tenant_id = session.tenant_id AND branch.id = session.branch_id
     JOIN cash_registers register ON register.tenant_id = session.tenant_id AND register.id = session.cash_register_id
     JOIN users responsible ON responsible.id = session.responsible_user_id
     WHERE session.tenant_id = $1
       AND session.status = 'APPROVED'
       AND (cardinality($2::uuid[]) = 0 OR session.branch_id = ANY($2::uuid[]))
       ${ANCHOR}
     ORDER BY session.operational_date
     LIMIT $5`,
    params(scope)
  );
  return result.rows;
}

/**
 * Diferencias de caja. `ownOnly` = las que el usuario debe explicar; si no,
 * las del alcance que esperan decisión.
 */
export async function differences(
  client: PoolClient,
  scope: CashTaskScope,
  ownOnly: boolean
): Promise<CashTaskRow[]> {
  const result = await client.query(
    `SELECT difference.id,
            CASE WHEN $6::boolean THEN 'CASH_DIFFERENCE_TO_EXPLAIN' ELSE 'CASH_DIFFERENCE_TO_DECIDE' END AS code,
            COALESCE(register.name, 'Bóveda') AS reference,
            responsible.name AS "actorName",
            difference.branch_id AS "branchId", branch.name AS "branchName",
            difference.amount::text AS amount, difference.currency,
            difference.operational_date::text AS "referenceDate",
            difference.status
     FROM cash_reconciliation_differences difference
     JOIN branches branch ON branch.tenant_id = difference.tenant_id AND branch.id = difference.branch_id
     LEFT JOIN cash_registers register ON register.tenant_id = difference.tenant_id AND register.id = difference.cash_register_id
     LEFT JOIN users responsible ON responsible.id = difference.responsible_user_id
     WHERE difference.tenant_id = $1
       AND (
         ($6::boolean AND difference.responsible_user_id = $3
           AND difference.status IN ('PENDING_EXPLANATION', 'PENDING'))
         OR (NOT $6::boolean
           AND difference.status IN ('UNDER_REVIEW', 'JUSTIFIED', 'ESCALATED', 'PENDING_EXPLANATION', 'PENDING')
           AND (cardinality($2::uuid[]) = 0 OR difference.branch_id = ANY($2::uuid[])))
       )
       ${ANCHOR}
     ORDER BY difference.created_at
     LIMIT $5`,
    [...params(scope), ownOnly]
  );
  return result.rows;
}

/** Traslados que esperan un paso: aprobar, despachar o recibir. */
export async function transfers(
  client: PoolClient,
  scope: CashTaskScope,
  step: 'APPROVE' | 'DISPATCH' | 'RECEIVE'
): Promise<CashTaskRow[]> {
  const status = step === 'APPROVE' ? 'REQUESTED' : step === 'DISPATCH' ? 'APPROVED' : 'DISPATCHED';
  const branchColumn = step === 'RECEIVE' ? 'transfer.destination_branch_id' : 'transfer.source_branch_id';
  const result = await client.query(
    `SELECT transfer.id, 'CASH_TRANSFER_TO_${step}' AS code,
            transfer.transfer_code AS reference,
            requester.name AS "actorName",
            ${branchColumn} AS "branchId", branch.name AS "branchName",
            transfer.amount::text AS amount, transfer.currency,
            transfer.operational_date::text AS "referenceDate",
            transfer.status
     FROM cash_transfers transfer
     LEFT JOIN branches branch ON branch.tenant_id = transfer.tenant_id AND branch.id = ${branchColumn}
     LEFT JOIN users requester ON requester.id = transfer.requested_by
     WHERE transfer.tenant_id = $1
       AND transfer.status = $6
       AND (cardinality($2::uuid[]) = 0 OR ${branchColumn} = ANY($2::uuid[]))
       ${ANCHOR}
     ORDER BY transfer.requested_at
     LIMIT $5`,
    [...params(scope), status]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------
// Agenda
// ---------------------------------------------------------------------------

export interface AgendaTaskRow {
  id: string;
  title: string;
  taskType: string;
  priority: string;
  status: string;
  scheduledFor: string;
  localDate: string;
  clientId: string | null;
  clientName: string | null;
  loanId: string | null;
  loanNumber: string | null;
  branchId: string | null;
  branchName: string | null;
  completedAt: string | null;
}

/**
 * Tareas de agenda asignadas al usuario: pendientes, o completadas en los
 * últimos días. Son el único hecho con «completado» propio; lo demás
 * desaparece cuando el hecho se resuelve.
 */
export async function agendaTasks(
  client: PoolClient,
  input: { tenantId: string; userId: string; branchIds: string[]; completed: boolean; sinceDays: number; limit: number }
): Promise<AgendaTaskRow[]> {
  const result = await client.query(
    `SELECT task.id, task.title, task.task_type AS "taskType", task.priority, task.status,
            task.scheduled_for AS "scheduledFor",
            (task.scheduled_for AT TIME ZONE organization.timezone)::date::text AS "localDate",
            task.client_id AS "clientId",
            CASE WHEN customer.id IS NULL THEN NULL
                 ELSE ${clientNameSql('customer')} END AS "clientName",
            task.loan_id AS "loanId", loan.loan_number AS "loanNumber",
            task.branch_id AS "branchId", branch.name AS "branchName",
            task.completed_at AS "completedAt"
     FROM agenda_tasks task
     JOIN organizations organization ON organization.id = task.tenant_id
     LEFT JOIN clients customer ON customer.tenant_id = task.tenant_id AND customer.id = task.client_id
     LEFT JOIN loans loan ON loan.tenant_id = task.tenant_id AND loan.id = task.loan_id
     LEFT JOIN branches branch ON branch.tenant_id = task.tenant_id AND branch.id = task.branch_id
     WHERE task.tenant_id = $1
       AND task.assigned_to_user_id = $2
       AND (cardinality($3::uuid[]) = 0 OR task.branch_id IS NULL OR task.branch_id = ANY($3::uuid[]))
       AND (
         ($4::boolean = false AND task.status = 'PENDING')
         OR ($4::boolean AND task.status = 'COMPLETED'
             AND task.completed_at >= CURRENT_TIMESTAMP - make_interval(days => $5))
       )
     ORDER BY CASE WHEN $4::boolean THEN task.completed_at END DESC, task.scheduled_for
     LIMIT $6`,
    [input.tenantId, input.userId, input.branchIds, input.completed, input.sinceDays, input.limit]
  );
  return result.rows;
}
