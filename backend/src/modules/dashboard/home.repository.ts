import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { schedulePaidByLoanSql } from '../loans/loan-balance.sql.js';
import type { PoolClient } from 'pg';

/**
 * Consultas del Inicio orientado a la función operativa.
 *
 * Cada bloque lee solo lo que su función necesita y siempre dentro del
 * tenant y del alcance de sucursal que ya impone la RLS. Ninguna consulta
 * decide permisos: eso lo hace el servicio con la sesión autenticada.
 */

export type OperationalFunctionCode =
  | 'GENERAL'
  | 'CASHIER'
  | 'CASH_OFFICER'
  | 'BUSINESS_OFFICER';

/**
 * Función operativa efectiva del usuario.
 *
 * La fuente canónica desde la migración 132 es
 * `operational_function_assignments`; el campo `operational_type` de la
 * membresía sigue como respaldo para datos anteriores. Un usuario tiene una
 * sola función vigente: la última en entrar en vigor.
 */
export async function operationalFunction(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<{ functionCode: OperationalFunctionCode; cashierCode: string | null }> {
  const result = await client.query(
    `SELECT
       COALESCE(assignment.function_code, m.operational_type, 'GENERAL') AS "functionCode",
       identity.cashier_code AS "cashierCode"
     FROM memberships m
     LEFT JOIN LATERAL (
       SELECT a.function_code
       FROM operational_function_assignments a
       WHERE a.tenant_id = m.tenant_id
         AND a.user_id = m.user_id
         AND a.status = 'ACTIVE'
         AND a.effective_from <= CURRENT_DATE
         AND (a.effective_until IS NULL OR a.effective_until >= CURRENT_DATE)
       ORDER BY a.effective_from DESC, a.assigned_at DESC
       LIMIT 1
     ) assignment ON true
     LEFT JOIN cashier_identities_132 identity
       ON identity.tenant_id = m.tenant_id AND identity.user_id = m.user_id
     WHERE m.tenant_id = $1 AND m.user_id = $2`,
    [tenantId, userId]
  );
  const row = result.rows[0];
  const code = row?.functionCode as string | undefined;
  const known: OperationalFunctionCode[] = ['GENERAL', 'CASHIER', 'CASH_OFFICER', 'BUSINESS_OFFICER'];
  return {
    functionCode: known.includes(code as OperationalFunctionCode)
      ? (code as OperationalFunctionCode)
      : 'GENERAL',
    cashierCode: (row?.cashierCode as string | null) ?? null
  };
}

// ---------------------------------------------------------------------------
// Cajero
// ---------------------------------------------------------------------------

export interface CashierAssignmentRow {
  registerId: string;
  registerCode: string;
  registerName: string;
  branchId: string;
  branchName: string;
  currency: string;
}

/** Caja asignada al cajero, con nombres para mostrar. */
export async function cashierAssignment(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<CashierAssignmentRow | null> {
  const result = await client.query(
    `SELECT register.id AS "registerId",
            register.code AS "registerCode",
            register.name AS "registerName",
            branch.id AS "branchId",
            branch.name AS "branchName",
            assignment.currency
     FROM cash_register_assignments assignment
     JOIN cash_registers register
       ON register.tenant_id = assignment.tenant_id
      AND register.id = assignment.cash_register_id
     JOIN branches branch
       ON branch.tenant_id = assignment.tenant_id
      AND branch.id = assignment.branch_id
     WHERE assignment.tenant_id = $1
       AND assignment.cashier_user_id = $2
       AND assignment.status = 'ACTIVE'
       AND assignment.effective_from <= CURRENT_DATE
       AND (assignment.effective_until IS NULL OR assignment.effective_until >= CURRENT_DATE)
     ORDER BY assignment.assigned_at DESC
     LIMIT 1`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export interface CashierSessionRow {
  id: string;
  sessionCode: string;
  status: string;
  operationalDate: string;
  openedAt: string | null;
  openingAmount: string;
  currency: string;
  registerName: string;
  branchName: string;
}

/**
 * Jornada viva del cajero: la última que no ha terminado. Una jornada
 * CLOSED o CANCELLED ya no le pide nada.
 */
export async function cashierLiveSession(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<CashierSessionRow | null> {
  const result = await client.query(
    `SELECT session.id,
            session.session_code AS "sessionCode",
            session.status,
            session.operational_date::text AS "operationalDate",
            session.opened_at AS "openedAt",
            session.opening_amount::text AS "openingAmount",
            session.currency,
            register.name AS "registerName",
            branch.name AS "branchName"
     FROM cash_sessions session
     JOIN cash_registers register
       ON register.tenant_id = session.tenant_id
      AND register.id = session.cash_register_id
     JOIN branches branch
       ON branch.tenant_id = session.tenant_id
      AND branch.id = session.branch_id
     WHERE session.tenant_id = $1
       AND session.responsible_user_id = $2
       AND session.status NOT IN ('CLOSED', 'CANCELLED')
     ORDER BY session.operational_date DESC, session.opened_at DESC NULLS LAST
     LIMIT 1`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export interface RecentPaymentRow {
  id: string;
  receiptNumber: string;
  clientName: string;
  loanNumber: string;
  amount: string;
  currency: string;
  method: string;
  paymentDate: string;
}

/** Últimos cobros de la jornada, los que el cajero acaba de registrar. */
export async function sessionRecentPayments(
  client: PoolClient,
  tenantId: string,
  sessionId: string,
  limit = 5
): Promise<RecentPaymentRow[]> {
  const result = await client.query(
    `SELECT payment.id,
            payment.receipt_number AS "receiptNumber",
            client.first_name || ' ' || client.last_name AS "clientName",
            loan.loan_number AS "loanNumber",
            payment.amount::text AS amount,
            payment.currency,
            payment.method,
            payment.payment_date AS "paymentDate"
     FROM payments payment
     JOIN loans loan ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
     JOIN clients client ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
     WHERE payment.tenant_id = $1
       AND payment.cash_session_id = $2
       AND payment.status = 'CONFIRMED'
     ORDER BY payment.payment_date DESC
     LIMIT $3`,
    [tenantId, sessionId, limit]
  );
  return result.rows;
}

export interface CashierSessionFlowsRow {
  openingAmount: string;
  cashPayments: string;
  cashPaymentCount: number;
  otherPayments: string;
  otherPaymentCount: number;
  movementsIn: string;
  movementsOut: string;
  custodyIn: string;
  custodyOut: string;
}

/**
 * Entradas y salidas de efectivo de la jornada, separadas.
 *
 * Mismos hechos y mismos predicados que `cash.sessionSummary`, que es quien
 * fija el esperado: aquí solo se parten en lo que entró y lo que salió para
 * que el cajero lea su gaveta como la cuenta. Nada se guarda ni se decide.
 */
export async function cashierSessionFlows(
  client: PoolClient,
  tenantId: string,
  sessionId: string
): Promise<CashierSessionFlowsRow> {
  const result = await client.query(
    `WITH target AS (
       SELECT * FROM cash_sessions WHERE tenant_id = $1 AND id = $2
     ),
     payment_totals AS (
       SELECT
         coalesce(sum(payment.amount) FILTER (WHERE payment.method = 'CASH'), 0)::numeric(18,2) AS cash_amount,
         count(*) FILTER (WHERE payment.method = 'CASH')::int AS cash_count,
         coalesce(sum(payment.amount) FILTER (WHERE payment.method <> 'CASH'), 0)::numeric(18,2) AS other_amount,
         count(*) FILTER (WHERE payment.method <> 'CASH')::int AS other_count
       FROM payments payment
       JOIN target ON target.tenant_id = payment.tenant_id AND target.id = payment.cash_session_id
       WHERE payment.status = 'CONFIRMED'
     ),
     movement_totals AS (
       SELECT
         coalesce(sum(movement.amount) FILTER (WHERE movement.direction = 'INFLOW'), 0)::numeric(18,2) AS inflow,
         coalesce(sum(movement.amount) FILTER (WHERE movement.direction = 'OUTFLOW'), 0)::numeric(18,2) AS outflow
       FROM cash_movements movement
       JOIN target ON target.tenant_id = movement.tenant_id AND target.id = movement.cash_session_id
       WHERE movement.status = 'POSTED'
     ),
     delivery_totals AS (
       SELECT
         coalesce(sum(delivery.amount) FILTER (WHERE delivery.direction = 'OFFICER_TO_CASHIER'), 0)::numeric(18,2) AS inflow,
         coalesce(sum(delivery.amount) FILTER (WHERE delivery.direction <> 'OFFICER_TO_CASHIER'), 0)::numeric(18,2) AS outflow
       FROM cash_fund_deliveries delivery
       JOIN target ON target.tenant_id = delivery.tenant_id AND target.id = delivery.cash_session_id
       WHERE delivery.status = 'CONFIRMED' AND delivery.delivery_type <> 'OPENING'
     ),
     transfer_totals AS (
       SELECT
         coalesce(sum(coalesce(transfer.confirmed_amount, transfer.amount))
           FILTER (WHERE transfer.transfer_type = 'OFFICER_TO_CASHIER'
                     AND transfer.status IN ('RECEIVED', 'RECONCILED', 'REVERSED')), 0)::numeric(18,2) AS inflow,
         coalesce(sum(transfer.amount)
           FILTER (WHERE transfer.transfer_type = 'CASHIER_TO_OFFICER'
                     AND transfer.status IN ('DISPATCHED', 'RECEIVED', 'RECONCILED', 'REJECTED', 'REVERSED')), 0)::numeric(18,2) AS outflow
       FROM cash_transfers transfer
       JOIN target ON target.tenant_id = transfer.tenant_id AND target.id = transfer.cash_session_id
     )
     SELECT target.opening_amount::text AS "openingAmount",
            payment.cash_amount::text AS "cashPayments",
            payment.cash_count AS "cashPaymentCount",
            payment.other_amount::text AS "otherPayments",
            payment.other_count AS "otherPaymentCount",
            movement.inflow::text AS "movementsIn",
            movement.outflow::text AS "movementsOut",
            (delivery.inflow + transfer.inflow)::text AS "custodyIn",
            (delivery.outflow + transfer.outflow)::text AS "custodyOut"
     FROM target
     CROSS JOIN payment_totals payment
     CROSS JOIN movement_totals movement
     CROSS JOIN delivery_totals delivery
     CROSS JOIN transfer_totals transfer`,
    [tenantId, sessionId]
  );
  return result.rows[0];
}

export interface CashierPendingRow {
  id: string;
  reference: string;
  amount: string | null;
  currency: string | null;
  actorName: string | null;
  status: string;
}

/** Entregas del oficial que el cajero tiene que contar y confirmar. */
export async function cashierDeliveriesToConfirm(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<CashierPendingRow[]> {
  const result = await client.query(
    `SELECT delivery.id, delivery.delivery_code AS reference,
            delivery.amount::text AS amount, delivery.currency,
            officer.name AS "actorName", delivery.status
     FROM cash_fund_deliveries delivery
     LEFT JOIN users officer ON officer.id = delivery.officer_user_id
     WHERE delivery.tenant_id = $1
       AND delivery.cashier_user_id = $2
       AND delivery.direction = 'OFFICER_TO_CASHIER'
       AND delivery.status = 'PENDING_CONFIRMATION'
     ORDER BY delivery.registered_at`,
    [tenantId, userId]
  );
  return result.rows;
}

/** Traslados despachados hacia el cajero que esperan su recuento. */
export async function cashierTransfersToReceive(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<CashierPendingRow[]> {
  const result = await client.query(
    `SELECT transfer.id, transfer.transfer_code AS reference,
            transfer.amount::text AS amount, transfer.currency,
            sender.name AS "actorName", transfer.status
     FROM cash_transfers transfer
     LEFT JOIN users sender ON sender.id = transfer.sender_user_id
     WHERE transfer.tenant_id = $1
       AND transfer.receiver_user_id = $2
       AND transfer.transfer_type = 'OFFICER_TO_CASHIER'
       AND transfer.status = 'DISPATCHED'
     ORDER BY transfer.dispatched_at`,
    [tenantId, userId]
  );
  return result.rows;
}

/** Diferencias que esperan la explicación del cajero (no las que ya revisa el oficial). */
export async function cashierDifferencesToExplain(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<CashierPendingRow[]> {
  const result = await client.query(
    `SELECT difference.id,
            COALESCE(register.name, 'Caja') AS reference,
            difference.amount::text AS amount, difference.currency,
            difference.difference_type AS "actorName", difference.status
     FROM cash_reconciliation_differences difference
     LEFT JOIN cash_registers register
       ON register.tenant_id = difference.tenant_id AND register.id = difference.cash_register_id
     WHERE difference.tenant_id = $1
       AND difference.responsible_user_id = $2
       AND difference.status IN ('PENDING_EXPLANATION', 'PENDING')
     ORDER BY difference.created_at`,
    [tenantId, userId]
  );
  return result.rows;
}

export type CashierActivityKind = 'PAYMENT' | 'PAYMENT_VOID' | 'DELIVERY' | 'RETURN' | 'TRANSFER' | 'MOVEMENT';

export interface CashierActivityRow {
  id: string;
  kind: CashierActivityKind;
  at: string;
  reference: string;
  /** Cliente del cobro, oficial de la entrega o motivo del movimiento. */
  subject: string | null;
  detail: string | null;
  amount: string;
  currency: string;
  direction: 'IN' | 'OUT';
  status: string;
}

/**
 * Lo último que hizo el cajero en su jornada: cobros y anulaciones,
 * entregas y devoluciones de efectivo, traslados y movimientos. Lectura
 * directa de cada tabla, sin tabla de actividad ni copia.
 */
export async function cashierRecentActivity(
  client: PoolClient,
  tenantId: string,
  sessionId: string,
  limit = 8,
  scope: { clientsVisible: boolean; readArchivedClients: boolean; assignedOnly: boolean; userId: string } = {
    clientsVisible: false, readArchivedClients: false, assignedOnly: true, userId: ''
  }
): Promise<CashierActivityRow[]> {
  const result = await client.query(
    `SELECT * FROM (
       SELECT payment.id,
              CASE WHEN payment.status = 'VOIDED' THEN 'PAYMENT_VOID' ELSE 'PAYMENT' END::text AS kind,
              CASE WHEN payment.status = 'VOIDED' THEN coalesce(payment.voided_at, payment.created_at) ELSE payment.created_at END AS at,
              payment.receipt_number::text AS reference,
              CASE WHEN $4::boolean THEN (client.first_name || ' ' || client.last_name)::text ELSE NULL END AS subject,
              loan.loan_number::text AS detail,
              payment.amount::text AS amount, payment.currency::text AS currency,
              CASE WHEN payment.status = 'VOIDED' THEN 'OUT' ELSE 'IN' END AS direction,
              payment.status::text AS status
       FROM payments payment
       JOIN loans loan ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
       JOIN clients client ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
       WHERE payment.tenant_id = $1 AND payment.cash_session_id = $2
         AND payment.status IN ('CONFIRMED', 'VOIDED')
         AND ($5::boolean OR (client.is_archived = false AND client.is_anonymized = false))
         AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
       UNION ALL
       SELECT delivery.id,
              CASE WHEN delivery.direction = 'OFFICER_TO_CASHIER' THEN 'DELIVERY' ELSE 'RETURN' END AS kind,
              coalesce(delivery.confirmed_at, delivery.registered_at) AS at,
              delivery.delivery_code::text AS reference,
              officer.name::text AS subject,
              delivery.delivery_type::text AS detail,
              coalesce(delivery.confirmed_amount, delivery.amount)::text AS amount, delivery.currency::text AS currency,
              CASE WHEN delivery.direction = 'OFFICER_TO_CASHIER' THEN 'IN' ELSE 'OUT' END::text AS direction,
              delivery.status::text AS status
       FROM cash_fund_deliveries delivery
       LEFT JOIN users officer ON officer.id = delivery.officer_user_id
       WHERE delivery.tenant_id = $1 AND delivery.cash_session_id = $2
         AND delivery.status IN ('CONFIRMED', 'PENDING_CONFIRMATION')
       UNION ALL
       SELECT transfer.id, 'TRANSFER' AS kind,
              coalesce(transfer.received_at, transfer.dispatched_at, transfer.requested_at) AS at,
              transfer.transfer_code::text AS reference,
              (CASE WHEN transfer.transfer_type = 'OFFICER_TO_CASHIER' THEN sender.name ELSE receiver.name END)::text AS subject,
              transfer.transfer_type::text AS detail,
              coalesce(transfer.confirmed_amount, transfer.amount)::text AS amount, transfer.currency::text AS currency,
              CASE WHEN transfer.transfer_type = 'OFFICER_TO_CASHIER' THEN 'IN' ELSE 'OUT' END AS direction,
              transfer.status::text AS status
       FROM cash_transfers transfer
       LEFT JOIN users sender ON sender.id = transfer.sender_user_id
       LEFT JOIN users receiver ON receiver.id = transfer.receiver_user_id
       WHERE transfer.tenant_id = $1 AND transfer.cash_session_id = $2
         AND transfer.status IN ('DISPATCHED', 'RECEIVED', 'RECONCILED', 'REJECTED', 'REVERSED')
       UNION ALL
       SELECT movement.id, 'MOVEMENT' AS kind,
              movement.created_at AS at,
              coalesce(movement.sequence_code, movement.category)::text AS reference,
              movement.reason::text AS subject,
              movement.movement_type::text AS detail,
              movement.amount::text AS amount, movement.currency::text AS currency,
              CASE WHEN movement.direction = 'INFLOW' THEN 'IN' ELSE 'OUT' END AS direction,
              movement.status::text AS status
       FROM cash_movements movement
       WHERE movement.tenant_id = $1 AND movement.cash_session_id = $2
         AND movement.status IN ('POSTED', 'REVERSED')
     ) activity
     ORDER BY at DESC, kind, id
     LIMIT $3`,
    [tenantId, sessionId, limit, scope.clientsVisible, scope.readArchivedClients, scope.assignedOnly, scope.userId || null]
  );
  return result.rows;
}

// ---------------------------------------------------------------------------
// Oficial de caja
// ---------------------------------------------------------------------------

export interface RegisterStateRow {
  registerId: string;
  registerCode: string;
  registerName: string;
  branchName: string;
  currency: string;
  cashierName: string | null;
  sessionId: string | null;
  sessionStatus: string | null;
  sessionDate: string | null;
}

/**
 * Estado de cada caja activa del alcance: la última jornada viva o, si no
 * hay ninguna, la de hoy ya cerrada. Una caja sin fila de jornada está sin
 * abrir.
 */
export async function registerStates(
  client: PoolClient,
  input: { tenantId: string; branchIds: string[]; operationalDate: string }
): Promise<RegisterStateRow[]> {
  const result = await client.query(
    `SELECT register.id AS "registerId",
            register.code AS "registerCode",
            register.name AS "registerName",
            branch.name AS "branchName",
            register.currency,
            cashier.name AS "cashierName",
            session.id AS "sessionId",
            session.status AS "sessionStatus",
            session.operational_date::text AS "sessionDate"
     FROM cash_registers register
     JOIN branches branch
       ON branch.tenant_id = register.tenant_id AND branch.id = register.branch_id
     LEFT JOIN LATERAL (
       SELECT s.id, s.status, s.operational_date, s.responsible_user_id
       FROM cash_sessions s
       WHERE s.tenant_id = register.tenant_id
         AND s.cash_register_id = register.id
         AND (s.status NOT IN ('CLOSED', 'CANCELLED') OR s.operational_date = $3::date)
       ORDER BY (s.status NOT IN ('CLOSED', 'CANCELLED')) DESC,
                s.operational_date DESC, s.opened_at DESC NULLS LAST
       LIMIT 1
     ) session ON true
     LEFT JOIN users cashier ON cashier.id = session.responsible_user_id
     WHERE register.tenant_id = $1
       AND register.status = 'ACTIVE'
       AND (cardinality($2::uuid[]) = 0 OR register.branch_id = ANY($2::uuid[]))
     ORDER BY branch.name, register.code`,
    [input.tenantId, input.branchIds, input.operationalDate]
  );
  return result.rows;
}

export interface OfficerCounts {
  sessionsToReview: number;
  sessionsToClose: number;
  differencesToDecide: number;
  transfersToApprove: number;
  transfersToDispatch: number;
  transfersToReceive: number;
  limitExceptionsPending: number;
  auditsOpen: number;
  deliveriesAwaitingCashier: number;
  returnsToConfirm: number;
}

/** Contadores de trabajo del oficial, todos dentro de sus sucursales. */
export async function officerCounts(
  client: PoolClient,
  input: { tenantId: string; userId: string; branchIds: string[] }
): Promise<OfficerCounts> {
  const result = await client.query(
    `SELECT
       (SELECT count(*)::int FROM cash_sessions s
         WHERE s.tenant_id = $1 AND s.status IN ('SUBMITTED', 'UNDER_REVIEW')
           AND (cardinality($3::uuid[]) = 0 OR s.branch_id = ANY($3::uuid[]))) AS "sessionsToReview",
       (SELECT count(*)::int FROM cash_sessions s
         WHERE s.tenant_id = $1 AND s.status = 'APPROVED'
           AND (cardinality($3::uuid[]) = 0 OR s.branch_id = ANY($3::uuid[]))) AS "sessionsToClose",
       (SELECT count(*)::int FROM cash_reconciliation_differences d
         WHERE d.tenant_id = $1
           AND d.status IN ('PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'ESCALATED', 'PENDING')
           AND (cardinality($3::uuid[]) = 0 OR d.branch_id = ANY($3::uuid[]))) AS "differencesToDecide",
       (SELECT count(*)::int FROM cash_transfers t
         WHERE t.tenant_id = $1 AND t.status = 'REQUESTED'
           AND (cardinality($3::uuid[]) = 0 OR t.source_branch_id = ANY($3::uuid[])
                OR t.destination_branch_id = ANY($3::uuid[]))) AS "transfersToApprove",
       (SELECT count(*)::int FROM cash_transfers t
         WHERE t.tenant_id = $1 AND t.status = 'APPROVED'
           AND (cardinality($3::uuid[]) = 0 OR t.source_branch_id = ANY($3::uuid[]))) AS "transfersToDispatch",
       (SELECT count(*)::int FROM cash_transfers t
         WHERE t.tenant_id = $1 AND t.status = 'DISPATCHED'
           AND (cardinality($3::uuid[]) = 0 OR t.destination_branch_id = ANY($3::uuid[]))) AS "transfersToReceive",
       (SELECT count(*)::int FROM cash_limit_exception_requests r
         WHERE r.tenant_id = $1 AND r.status = 'PENDING') AS "limitExceptionsPending",
       (SELECT count(*)::int FROM cash_audits a
         WHERE a.tenant_id = $1 AND a.status IN ('OPEN', 'DECLARED')
           AND (cardinality($3::uuid[]) = 0 OR a.branch_id = ANY($3::uuid[]))) AS "auditsOpen",
       (SELECT count(*)::int FROM cash_fund_deliveries f
         WHERE f.tenant_id = $1 AND f.officer_user_id = $2
           AND f.status = 'PENDING_CONFIRMATION'
           AND f.direction = 'OFFICER_TO_CASHIER') AS "deliveriesAwaitingCashier",
       (SELECT count(*)::int FROM cash_fund_deliveries f
         WHERE f.tenant_id = $1 AND f.officer_user_id = $2
           AND f.status = 'PENDING_CONFIRMATION'
           AND f.direction = 'CASHIER_TO_OFFICER') AS "returnsToConfirm"`,
    [input.tenantId, input.userId, input.branchIds]
  );
  return result.rows[0];
}

export interface OfficerCustodyRow {
  id: string;
  custodyCode: string;
  status: string;
  operationalDate: string;
  allocatedAmount: string;
  currency: string;
}

/** Custodia viva del oficial: la que tiene abierta o en cierre. */
export async function officerLiveCustody(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<OfficerCustodyRow | null> {
  const result = await client.query(
    `SELECT id, custody_code AS "custodyCode", status,
            operational_date::text AS "operationalDate",
            allocated_amount::text AS "allocatedAmount", currency
     FROM cash_officer_custodies
     WHERE tenant_id = $1 AND officer_user_id = $2
       AND status NOT IN ('CLOSED', 'CANCELLED')
     ORDER BY operational_date DESC, opened_at DESC
     LIMIT 1`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

/** Sucursal y bóveda donde el oficial está habilitado. */
export async function officerBranch(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<{ branchId: string; branchName: string } | null> {
  const result = await client.query(
    `SELECT branch.id AS "branchId", branch.name AS "branchName"
     FROM cash_officer_assignments assignment
     JOIN branches branch
       ON branch.tenant_id = assignment.tenant_id AND branch.id = assignment.branch_id
     WHERE assignment.tenant_id = $1
       AND assignment.officer_user_id = $2
       AND assignment.status = 'ACTIVE'
       AND assignment.effective_from <= CURRENT_DATE
       AND (assignment.effective_until IS NULL OR assignment.effective_until >= CURRENT_DATE)
     ORDER BY assignment.assigned_at DESC
     LIMIT 1`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Oficial de negocios
// ---------------------------------------------------------------------------

export interface OfficerPortfolio {
  clients: number;
  activeLoans: number;
  balanceByCurrency: { currency: string; amount: string }[];
  overdueByCurrency: { currency: string; amount: string }[];
  overdueLoans: number;
  dueToday: number;
  pendingApproval: number;
  pendingDocuments: number;
  readyForDisbursement: number;
  promisesToday: number;
  brokenPromises: number;
}

/**
 * Cartera propia del oficial: solo clientes y préstamos asignados a él.
 * La mora se mide igual que en el resto de la aplicación: cuotas activas
 * con saldo y fecha de vencimiento anterior a la fecha operativa.
 */
export async function officerPortfolio(
  client: PoolClient,
  input: { tenantId: string; userId: string; operationalDate: string }
): Promise<OfficerPortfolio> {
  const counts = await client.query(
    `SELECT
       (SELECT count(*)::int FROM clients c
         WHERE c.tenant_id = $1 AND c.assigned_to = $2 AND c.status = 'ACTIVE') AS clients,
       (SELECT count(*)::int FROM loans l
         WHERE l.tenant_id = $1 AND l.assigned_to = $2
           AND l.status IN ('DISBURSED', 'ACTIVE')) AS "activeLoans",
       (SELECT count(*)::int FROM loans l
         WHERE l.tenant_id = $1 AND l.assigned_to = $2 AND l.status = 'PENDING_APPROVAL') AS "pendingApproval",
       (SELECT count(*)::int FROM loans l
         WHERE l.tenant_id = $1 AND l.assigned_to = $2
           AND l.status = 'APPROVED_PENDING_DOCUMENTS') AS "pendingDocuments",
       (SELECT count(*)::int FROM loans l
         WHERE l.tenant_id = $1 AND l.assigned_to = $2
           AND l.status = 'READY_FOR_DISBURSEMENT') AS "readyForDisbursement",
       (SELECT count(DISTINCT i.loan_id)::int FROM installments i
         JOIN loans l ON l.tenant_id = i.tenant_id AND l.id = i.loan_id
         WHERE i.tenant_id = $1 AND l.assigned_to = $2
           AND l.status IN (${LIVE_LOAN_STATUSES_SQL})
           AND i.is_active = true AND i.status <> 'PAID'
           AND i.total_amount > i.paid_amount AND i.due_date < $3::date) AS "overdueLoans",
       (SELECT count(*)::int FROM installments i
         JOIN loans l ON l.tenant_id = i.tenant_id AND l.id = i.loan_id
         WHERE i.tenant_id = $1 AND l.assigned_to = $2
           AND l.status IN (${LIVE_LOAN_STATUSES_SQL})
           AND i.is_active = true AND i.status <> 'PAID'
           AND i.total_amount > i.paid_amount AND i.due_date = $3::date) AS "dueToday",
       (SELECT count(*)::int FROM payment_promises p
         JOIN loans l ON l.tenant_id = p.tenant_id AND l.id = p.loan_id
         WHERE p.tenant_id = $1 AND l.assigned_to = $2
           AND p.status = 'OPEN' AND p.promised_date = $3::date) AS "promisesToday",
       (SELECT count(*)::int FROM payment_promises p
         JOIN loans l ON l.tenant_id = p.tenant_id AND l.id = p.loan_id
         WHERE p.tenant_id = $1 AND l.assigned_to = $2
           AND (p.status = 'BROKEN' OR (p.status = 'OPEN' AND p.promised_date < $3::date))) AS "brokenPromises"`,
    [input.tenantId, input.userId, input.operationalDate]
  );
  const amounts = await client.query(
    `WITH paid AS (
       ${schedulePaidByLoanSql({ tenantParam: '$1' })}
     ),
     balance AS (
       SELECT l.currency,
              sum(greatest(l.total_payable - coalesce(paid.amount, 0), 0))::numeric(18,2)::text AS amount
       FROM loans l
       LEFT JOIN paid ON paid.loan_id = l.id
       WHERE l.tenant_id = $1 AND l.assigned_to = $2
         AND l.status IN ('DISBURSED', 'ACTIVE')
       GROUP BY l.currency
     ),
     overdue AS (
       SELECT l.currency,
              sum(greatest(i.total_amount - i.paid_amount, 0))::numeric(18,2)::text AS amount
       FROM installments i
       JOIN loans l ON l.tenant_id = i.tenant_id AND l.id = i.loan_id
       WHERE i.tenant_id = $1 AND l.assigned_to = $2
         AND l.status IN (${LIVE_LOAN_STATUSES_SQL})
           AND i.is_active = true AND i.status <> 'PAID'
         AND i.total_amount > i.paid_amount AND i.due_date < $3::date
       GROUP BY l.currency
     )
     SELECT 'balance' AS metric, currency, amount FROM balance
     UNION ALL SELECT 'overdue', currency, amount FROM overdue`,
    [input.tenantId, input.userId, input.operationalDate]
  );
  const pick = (metric: string) => amounts.rows
    .filter((row) => row.metric === metric)
    .map((row) => ({ currency: row.currency as string, amount: row.amount as string }));
  return {
    ...counts.rows[0],
    balanceByCurrency: pick('balance'),
    overdueByCurrency: pick('overdue')
  };
}

export interface AgendaTaskRow {
  id: string;
  title: string;
  taskType: string;
  priority: string;
  scheduledFor: string;
  clientName: string | null;
  loanNumber: string | null;
  overdue: boolean;
}

/**
 * Tareas del usuario para hoy, más las atrasadas que siguen pendientes.
 * «Hoy» se mide en la zona horaria de la empresa.
 */
export async function todayTasks(
  client: PoolClient,
  input: { tenantId: string; userId: string; operationalDate: string; limit?: number;
    clientsVisible?: boolean; loansVisible?: boolean; readArchivedClients?: boolean; assignedOnly?: boolean }
): Promise<{ items: AgendaTaskRow[]; overdueCount: number; todayCount: number }> {
  const result = await client.query(
    `WITH scoped AS (
       SELECT task.id, task.title, task.task_type AS "taskType", task.priority,
              task.scheduled_for AS "scheduledFor",
              (task.scheduled_for AT TIME ZONE org.timezone)::date AS task_day,
              client.first_name || ' ' || client.last_name AS "clientName",
              loan.loan_number AS "loanNumber"
       FROM agenda_tasks task
       JOIN organizations org ON org.id = task.tenant_id
       LEFT JOIN clients client ON client.tenant_id = task.tenant_id AND client.id = task.client_id
       LEFT JOIN loans loan ON loan.tenant_id = task.tenant_id
         AND loan.id = COALESCE(task.loan_id, task.application_id)
       LEFT JOIN clients loan_client ON loan_client.tenant_id = loan.tenant_id AND loan_client.id = loan.client_id
       WHERE task.tenant_id = $1
         AND task.assigned_to_user_id = $2
         AND task.status = 'PENDING'
         AND (task.client_id IS NULL OR ($5::boolean AND client.id IS NOT NULL
           AND ($7::boolean OR (client.is_archived = false AND client.is_anonymized = false))
           AND ($8::boolean = false OR client.assigned_to = $2 OR EXISTS (
             SELECT 1 FROM loans scoped_loan WHERE scoped_loan.tenant_id = task.tenant_id
               AND scoped_loan.client_id = client.id AND scoped_loan.assigned_to = $2))))
         AND (COALESCE(task.loan_id, task.application_id) IS NULL OR ($5::boolean AND $6::boolean
           AND loan.id IS NOT NULL AND loan_client.id IS NOT NULL
           AND ($7::boolean OR (loan_client.is_archived = false AND loan_client.is_anonymized = false))
           AND ($8::boolean = false OR loan.assigned_to = $2)))
     )
     SELECT id, title, "taskType", priority, "scheduledFor", "clientName", "loanNumber",
            (task_day < $3::date) AS overdue,
            count(*) FILTER (WHERE task_day < $3::date) OVER ()::int AS "overdueCount",
            count(*) FILTER (WHERE task_day = $3::date) OVER ()::int AS "todayCount"
     FROM scoped
     WHERE task_day <= $3::date
     ORDER BY "scheduledFor", id
     LIMIT $4`,
    [input.tenantId, input.userId, input.operationalDate, input.limit ?? 6,
      input.clientsVisible ?? false, input.loansVisible ?? false, input.readArchivedClients ?? false, input.assignedOnly ?? true]
  );
  const first = result.rows[0];
  return {
    items: result.rows.map((row) => ({
      id: row.id, title: row.title, taskType: row.taskType, priority: row.priority,
      scheduledFor: row.scheduledFor, clientName: row.clientName,
      loanNumber: row.loanNumber, overdue: row.overdue
    })),
    overdueCount: first?.overdueCount ?? 0,
    todayCount: first?.todayCount ?? 0
  };
}

export interface PromiseRow {
  id: string;
  clientName: string;
  loanNumber: string;
  loanId: string;
  promisedAmount: string;
  promisedDate: string;
  currency: string;
}

/** Promesas de pago que vencen hoy en la cartera del oficial. */
export async function promisesDueToday(
  client: PoolClient,
  input: { tenantId: string; userId: string; operationalDate: string; limit?: number; readArchivedClients?: boolean }
): Promise<PromiseRow[]> {
  const result = await client.query(
    `SELECT promise.id,
            client.first_name || ' ' || client.last_name AS "clientName",
            loan.loan_number AS "loanNumber",
            loan.id AS "loanId",
            promise.promised_amount::text AS "promisedAmount",
            promise.promised_date::text AS "promisedDate",
            loan.currency
     FROM payment_promises promise
     JOIN loans loan ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
     JOIN clients client ON client.tenant_id = loan.tenant_id AND client.id = loan.client_id
     WHERE promise.tenant_id = $1
       AND loan.assigned_to = $2
       AND promise.status = 'OPEN'
       AND promise.promised_date = $3::date
       AND ($5::boolean OR (client.is_archived = false AND client.is_anonymized = false))
     ORDER BY promise.promised_amount DESC, promise.id
     LIMIT $4`,
    [input.tenantId, input.userId, input.operationalDate, input.limit ?? 5, input.readArchivedClients ?? false]
  );
  return result.rows;
}
