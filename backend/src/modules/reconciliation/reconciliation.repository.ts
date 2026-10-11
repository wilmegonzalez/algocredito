import type { PoolClient } from 'pg';
import { CLOSED_DIFFERENCE_STATUSES } from '../cash/cash-differences.repository.js';
import { repository } from '../../core/database/repository.js';

export const reconciliationRepository = repository;

export type FindingSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export type ReconciliationFinding = {
  id: string;
  findingType: string;
  severity: FindingSeverity;
  branchId: string | null;
  clientId: string | null;
  clientName: string | null;
  loanId: string | null;
  loanNumber: string | null;
  paymentId: string | null;
  expectedAmount: string | null;
  foundAmount: string | null;
  differenceAmount: string | null;
  detail: Record<string, unknown>;
  detectedAt: string;
  operationalDate: string;
  reviewStatus: string;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
};

/**
 * Ejecuta el detector y persiste lo hallado.
 *
 * El detector vive en PostgreSQL (`detect_financial_inconsistencies_067`) y
 * es de solo lectura: **nunca** modifica un importe confirmado. Aquí solo se
 * registra lo encontrado.
 *
 * Cada hallazgo se identifica por su causa (`fingerprint`), no por el momento
 * de la detección: volver a pasar el detector actualiza la fila existente en
 * vez de acumular copias del mismo problema. Un hallazgo ya revisado conserva
 * su estado; solo se refrescan los importes por si la diferencia cambió.
 */
export async function runDetection(
  client: PoolClient,
  input: { tenantId: string; operationalDate: string }
): Promise<{ detected: number; created: number }> {
  const result = await client.query<{ created: number }>(
    `WITH detected AS (
       SELECT * FROM detect_financial_inconsistencies_067($1)
     ),
     stored AS (
       INSERT INTO financial_reconciliation_findings (
         tenant_id, branch_id, client_id, loan_id, payment_id,
         finding_type, severity, expected_amount, found_amount,
         difference_amount, detail, operational_date, fingerprint
       )
       SELECT $1, detected.branch_id, detected.client_id, detected.loan_id,
              detected.payment_id, detected.finding_type, detected.severity,
              detected.expected_amount, detected.found_amount,
              detected.difference_amount, detected.detail, $2::date,
              detected.fingerprint
       FROM detected
       ON CONFLICT (tenant_id, fingerprint) DO UPDATE
         SET expected_amount = EXCLUDED.expected_amount,
             found_amount = EXCLUDED.found_amount,
             difference_amount = EXCLUDED.difference_amount,
             detail = EXCLUDED.detail
       RETURNING (xmax = 0) AS inserted
     )
     SELECT COUNT(*) FILTER (WHERE inserted)::int AS created FROM stored`,
    [input.tenantId, input.operationalDate]
  );
  const detected = await client.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count
     FROM detect_financial_inconsistencies_067($1)`,
    [input.tenantId]
  );
  return {
    detected: detected.rows[0]!.count,
    created: result.rows[0]?.created ?? 0
  };
}

/**
 * Alcance de un hallazgo para quien consulta, revisa o exporta.
 *
 * El mismo que aprobaciones, auditoría y exportaciones:
 * - Sucursal: sin acceso a todas, solo hallazgos de sus sucursales.
 * - Cartera asignada (`portfolio.assigned`): solo hallazgos de sus préstamos,
 *   de los cobros de sus préstamos o de sus clientes. Lo que no está ligado a
 *   préstamo, cobro ni cliente sigue visible.
 *
 * `allowed`, `assignedOnly` y `userId` son parámetros SQL (uuid[], boolean y
 * uuid).
 */
export function findingScopeSql(alias: string, allowed: string, assignedOnly: string, userId: string): string {
  return `(cardinality(${allowed}::uuid[]) = 0 OR ${alias}.branch_id = ANY(${allowed}::uuid[]))
    AND ${findingPortfolioScopeSql(alias, assignedOnly, userId)}`;
}

/** Solo la parte de cartera asignada de `findingScopeSql`. */
export function findingPortfolioScopeSql(alias: string, assignedOnly: string, userId: string): string {
  return `(${assignedOnly}::boolean = false OR CASE
      WHEN ${alias}.loan_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM loans AS scoped_loan
         WHERE scoped_loan.tenant_id = ${alias}.tenant_id AND scoped_loan.id = ${alias}.loan_id
           AND scoped_loan.assigned_to = ${userId}::uuid)
      WHEN ${alias}.payment_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM payments AS scoped_payment
          JOIN loans AS scoped_loan
            ON scoped_loan.tenant_id = scoped_payment.tenant_id AND scoped_loan.id = scoped_payment.loan_id
         WHERE scoped_payment.tenant_id = ${alias}.tenant_id AND scoped_payment.id = ${alias}.payment_id
           AND scoped_loan.assigned_to = ${userId}::uuid)
      WHEN ${alias}.client_id IS NOT NULL THEN EXISTS (
        SELECT 1 FROM clients AS scoped_client
         WHERE scoped_client.tenant_id = ${alias}.tenant_id AND scoped_client.id = ${alias}.client_id
           AND (scoped_client.assigned_to = ${userId}::uuid OR EXISTS (
             SELECT 1 FROM loans AS scoped_loan
              WHERE scoped_loan.tenant_id = scoped_client.tenant_id AND scoped_loan.client_id = scoped_client.id
                AND scoped_loan.assigned_to = ${userId}::uuid)))
      ELSE true
    END)`;
}

export type FindingScope = { allowedBranchIds: string[]; assignedOnly: boolean; userId: string };

export async function findings(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    severity: FindingSeverity | '';
    reviewStatus: string;
    findingType: string;
    page: number;
    limit: number;
  } & FindingScope
): Promise<{ items: ReconciliationFinding[]; total: number }> {
  const filters = `
    finding.tenant_id = $1
    AND ($2::uuid IS NULL OR finding.branch_id = $2::uuid)
    AND ($3::text = '' OR finding.severity = $3)
    AND ($4::text = '' OR finding.review_status = $4)
    AND ($5::text = '' OR finding.finding_type = $5)
    AND ${findingScopeSql('finding', '$6', '$7', '$8')}`;
  const params = [
    input.tenantId,
    input.branchId,
    input.severity,
    input.reviewStatus,
    input.findingType,
    input.allowedBranchIds,
    input.assignedOnly,
    input.userId
  ];
  const items = await client.query<ReconciliationFinding>(
    `SELECT finding.id,
            finding.finding_type AS "findingType",
            finding.severity,
            finding.branch_id AS "branchId",
            finding.client_id AS "clientId",
            NULLIF(btrim(
              COALESCE(customer.first_name, '') || ' '
              || COALESCE(customer.last_name, '')
            ), '') AS "clientName",
            finding.loan_id AS "loanId",
            loan.loan_number AS "loanNumber",
            finding.payment_id AS "paymentId",
            finding.expected_amount::text AS "expectedAmount",
            finding.found_amount::text AS "foundAmount",
            finding.difference_amount::text AS "differenceAmount",
            finding.detail,
            finding.detected_at AS "detectedAt",
            finding.operational_date::text AS "operationalDate",
            finding.review_status AS "reviewStatus",
            finding.reviewed_by AS "reviewedBy",
            reviewer.name AS "reviewedByName",
            finding.reviewed_at AS "reviewedAt",
            finding.review_notes AS "reviewNotes"
     FROM financial_reconciliation_findings AS finding
     LEFT JOIN clients AS customer
       ON customer.tenant_id = finding.tenant_id
      AND customer.id = finding.client_id
     LEFT JOIN loans AS loan
       ON loan.tenant_id = finding.tenant_id AND loan.id = finding.loan_id
     LEFT JOIN users AS reviewer ON reviewer.id = finding.reviewed_by
     WHERE ${filters}
     ORDER BY
       CASE finding.severity
         WHEN 'CRITICAL' THEN 1 WHEN 'WARNING' THEN 2 ELSE 3
       END,
       finding.detected_at DESC
     LIMIT $9 OFFSET $10`,
    [...params, input.limit, (input.page - 1) * input.limit]
  );
  const total = await client.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM financial_reconciliation_findings AS finding
     WHERE ${filters}`,
    params
  );
  return { items: items.rows, total: total.rows[0]!.total };
}

export async function summary(client: PoolClient, tenantId: string, scope: FindingScope) {
  const result = await client.query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE severity = 'CRITICAL')::int AS critical,
       COUNT(*) FILTER (WHERE severity = 'WARNING')::int AS warning,
       COUNT(*) FILTER (
         WHERE review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')
       )::int AS pending,
       MAX(detected_at) AS "lastDetectionAt"
     FROM financial_reconciliation_findings AS finding
     WHERE finding.tenant_id = $1
       AND ${findingScopeSql('finding', '$2', '$3', '$4')}`,
    [tenantId, scope.allowedBranchIds, scope.assignedOnly, scope.userId]
  );
  return result.rows[0];
}

export async function findingById(
  client: PoolClient,
  tenantId: string,
  findingId: string,
  lock: boolean,
  scope: FindingScope
) {
  // Fuera del alcance de quien consulta el hallazgo no existe para él.
  const result = await client.query(
    `SELECT finding.id, finding.finding_type AS "findingType", finding.severity,
            finding.review_status AS "reviewStatus", finding.loan_id AS "loanId"
     FROM financial_reconciliation_findings AS finding
     WHERE finding.tenant_id = $1 AND finding.id = $2
       AND ${findingScopeSql('finding', '$3', '$4', '$5')}
     ${lock ? 'FOR UPDATE OF finding' : ''}`,
    [tenantId, findingId, scope.allowedBranchIds, scope.assignedOnly, scope.userId]
  );
  return result.rows[0] ?? null;
}

/**
 * Cambia el estado de revisión. Nunca toca el importe de origen: corregir
 * dinero confirmado se hace con un reverso o un movimiento compensatorio, y
 * su identificador queda enlazado aquí.
 */
export async function reviewFinding(
  client: PoolClient,
  input: {
    tenantId: string;
    findingId: string;
    reviewStatus: string;
    notes: string;
    actorId: string;
    resolutionReference: string | null;
  }
) {
  const closing = ['RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE']
    .includes(input.reviewStatus);
  const result = await client.query(
    `UPDATE financial_reconciliation_findings
     SET review_status = $3,
         review_notes = $4,
         resolution_reference = $6::uuid,
         reviewed_by = CASE WHEN $7::boolean THEN $5::uuid ELSE NULL END,
         reviewed_at = CASE
           WHEN $7::boolean THEN CURRENT_TIMESTAMP ELSE NULL
         END
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, review_status AS "reviewStatus"`,
    [
      input.tenantId,
      input.findingId,
      input.reviewStatus,
      input.notes,
      input.actorId,
      input.resolutionReference,
      closing
    ]
  );
  return result.rows[0];
}

// ---------------------------------------------------------------------------
// Cierre de la fecha operativa
// ---------------------------------------------------------------------------

/**
 * Lo ocurrido en un día, para revisarlo antes de cerrarlo.
 *
 * Incluye los bloqueos: sesiones de cajero abiertas y cuadres sin resolver.
 * Una empresa que no usa Caja simplemente los ve en cero.
 */
export async function dayActivity(
  client: PoolClient,
  input: { tenantId: string; operationalDate: string }
) {
  const result = await client.query(
    `SELECT
       (
         SELECT COUNT(*)::int FROM payments
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status = 'CONFIRMED'
       ) AS "confirmedPayments",
       (
         SELECT CASE WHEN COUNT(DISTINCT currency)<=1 THEN COALESCE(SUM(amount),0)::text ELSE NULL END FROM payments
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status = 'CONFIRMED'
       ) AS "collectedAmount",
       (SELECT CASE WHEN COUNT(DISTINCT currency)=1 THEN MIN(currency)::text ELSE NULL END FROM payments
        WHERE tenant_id=$1 AND operational_date=$2::date AND status='CONFIRMED') AS "collectedCurrency",
       (SELECT COALESCE(jsonb_agg(totals ORDER BY currency),'[]'::jsonb) FROM (
         SELECT currency::text,SUM(amount)::text AS amount,COUNT(*)::int AS payments FROM payments
         WHERE tenant_id=$1 AND operational_date=$2::date AND status='CONFIRMED' GROUP BY currency
       ) totals) AS "collectedAmounts",
       (
         SELECT COUNT(*)::int FROM payments
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status = 'VOIDED'
       ) AS "voidedPayments",
       (
         SELECT COUNT(*)::int FROM loan_disbursements
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status = 'CONFIRMED'
       ) AS "confirmedDisbursements",
       (
         SELECT COUNT(*)::int FROM cash_sessions
         WHERE tenant_id = $1 AND operational_date = $2::date
       ) AS "cashSessions",
       (
         SELECT COUNT(*)::int FROM cash_sessions
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status IN ('OPEN', 'REOPENED')
       ) AS "openCashSessions",
       (
         SELECT COUNT(*)::int FROM cash_sessions
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status IN ('SUBMITTED', 'UNDER_REVIEW')
       ) AS "pendingReviewSessions",
       (
         SELECT COUNT(*)::int FROM cash_reconciliation_differences
         WHERE tenant_id = $1 AND operational_date = $2::date
           AND status <> ALL($3::text[])
       ) AS "unresolvedDifferences",
       (
         SELECT COUNT(*)::int FROM financial_reconciliation_findings
         WHERE tenant_id = $1
           AND severity = 'CRITICAL'
           AND review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')
       ) AS "criticalFindings"`,
    [input.tenantId, input.operationalDate, [...CLOSED_DIFFERENCE_STATUSES]]
  );
  return result.rows[0];
}

export async function dayClosure(
  client: PoolClient,
  tenantId: string,
  operationalDate: string,
  lock = false
) {
  const result = await client.query(
    `SELECT c.id, operational_date::text AS "operationalDate", status,
            closed_by AS "closedBy", closed_at AS "closedAt",
            closing_notes AS "closingNotes", summary,
            reopened_by AS "reopenedBy", reopened_at AS "reopenedAt",
            reopen_reason AS "reopenReason",
            latest.id AS "roundId", latest.round_number AS "roundNumber", latest.provenance
     FROM operational_day_closures c
     LEFT JOIN LATERAL (SELECT id, round_number, provenance FROM operational_day_closing_rounds r
       WHERE r.tenant_id=c.tenant_id AND r.closure_id=c.id ORDER BY round_number DESC LIMIT 1) latest ON true
     WHERE c.tenant_id = $1 AND c.operational_date = $2::date
     ${lock ? 'FOR UPDATE OF c' : ''}`,
    [tenantId, operationalDate]
  );
  return result.rows[0] ?? null;
}

export async function closeDay(
  client: PoolClient,
  input: {
    tenantId: string;
    operationalDate: string;
    actorId: string;
    notes: string | null;
    summary: Record<string, unknown>;
  }
) {
  const result = await client.query(
    `INSERT INTO operational_day_closures (
       tenant_id, operational_date, closed_by, closing_notes, summary
     ) VALUES ($1, $2::date, $3, $4, $5::jsonb)
     ON CONFLICT (tenant_id, operational_date) DO UPDATE
       SET status = 'CLOSED',
           closed_by = $3,
           closed_at = CURRENT_TIMESTAMP,
           closing_notes = $4,
           summary = $5::jsonb,
           reopened_by = NULL,
           reopened_at = NULL,
           reopen_reason = NULL
       WHERE operational_day_closures.status = 'REOPENED'
     RETURNING id, operational_date::text AS "operationalDate", status,
               closed_at AS "closedAt"`,
    [
      input.tenantId,
      input.operationalDate,
      input.actorId,
      input.notes,
      JSON.stringify(input.summary)
    ]
  );
  const closure = result.rows[0];
  if (!closure) return undefined;
  const round = await client.query(
    `SELECT id AS "roundId", round_number AS "roundNumber", provenance
     FROM operational_day_closing_rounds WHERE tenant_id=$1 AND closure_id=$2
     ORDER BY round_number DESC LIMIT 1`, [input.tenantId, closure.id]);
  return { ...closure, ...round.rows[0] };
}

export async function reopenDay(
  client: PoolClient,
  input: {
    tenantId: string;
    operationalDate: string;
    actorId: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE operational_day_closures
     SET status = 'REOPENED',
         reopened_by = $3,
         reopened_at = CURRENT_TIMESTAMP,
         reopen_reason = $4
     WHERE tenant_id = $1 AND operational_date = $2::date
       AND status = 'CLOSED'
     RETURNING id, operational_date::text AS "operationalDate", status,
               reopened_at AS "reopenedAt"`,
    [input.tenantId, input.operationalDate, input.actorId, input.reason]
  );
  return result.rows[0] ?? null;
}

export async function closedDays(
  client: PoolClient,
  input: { tenantId: string; limit: number; rounds?: boolean; operationalDate?: string; roundId?: string; beforeRound?: number }
) {
  if (input.rounds || input.roundId) {
    const result = await client.query(
      `SELECT r.id AS "roundId", r.closure_id AS "closureId", r.round_number AS "roundNumber", r.provenance,
              r.operational_date::text AS "operationalDate", r.closed_by AS "closedBy", r.closed_at AS "closedAt",
              r.closing_notes AS "closingNotes", r.summary,
              CASE WHEN reopen.id IS NULL THEN 'CLOSED' ELSE 'REOPENED' END AS status,
              c.status AS "operationalStatus",
              (c.status='CLOSED' AND NOT EXISTS (SELECT 1 FROM operational_day_closing_rounds later
                WHERE later.tenant_id=r.tenant_id AND later.closure_id=r.closure_id AND later.round_number>r.round_number)) AS "isCurrent",
              reopen.reopened_by AS "reopenedBy", reopen.reopened_at AS "reopenedAt", reopen.reopen_reason AS "reopenReason",
              closer.name AS "closedByName", reopener.name AS "reopenedByName"
         FROM operational_day_closing_rounds r
         JOIN operational_day_closures c ON c.tenant_id=r.tenant_id AND c.id=r.closure_id
         LEFT JOIN operational_day_round_reopenings reopen ON reopen.tenant_id=r.tenant_id AND reopen.round_id=r.id
         LEFT JOIN users closer ON closer.id=r.closed_by
         LEFT JOIN users reopener ON reopener.id=reopen.reopened_by
        WHERE r.tenant_id=$1 AND ($3::date IS NULL OR r.operational_date=$3::date)
          AND ($4::uuid IS NULL OR r.id=$4::uuid)
          AND ($5::integer IS NULL OR r.round_number<$5::integer)
        ORDER BY r.operational_date DESC, r.round_number DESC LIMIT $2`,
      [input.tenantId,input.limit,input.operationalDate ?? null,input.roundId ?? null,input.beforeRound ?? null]);
    return result.rows;
  }
  const result = await client.query(
    `SELECT operational_date::text AS "operationalDate", status,
            closed_at AS "closedAt", closing_notes AS "closingNotes",
            summary, reopened_at AS "reopenedAt",
            reopen_reason AS "reopenReason",
            closer.name AS "closedByName",
            reopener.name AS "reopenedByName"
     FROM operational_day_closures AS closure
     LEFT JOIN users AS closer ON closer.id = closure.closed_by
     LEFT JOIN users AS reopener ON reopener.id = closure.reopened_by
     WHERE closure.tenant_id = $1 AND ($3::date IS NULL OR closure.operational_date=$3::date)
     ORDER BY closure.operational_date DESC
     LIMIT $2`,
    [input.tenantId, input.limit, input.operationalDate ?? null]
  );
  return result.rows;
}
