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
  currency: string | null;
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
    search: string;
    canSeeClients: boolean;
    page: number;
    limit: number;
  } & FindingScope
): Promise<{ items: ReconciliationFinding[]; total: number }> {
  /*
   * La búsqueda cubre préstamo y recibo; el nombre del cliente solo para
   * quien puede ver clientes (política 12.1), para que no se pueda adivinar
   * un nombre buscando aunque no se muestre.
   */
  const filters = `
    finding.tenant_id = $1
    AND ($2::uuid IS NULL OR finding.branch_id = $2::uuid)
    AND ($3::text = '' OR finding.severity = $3)
    AND ($4::text = '' OR finding.review_status = $4)
    AND ($5::text = '' OR finding.finding_type = $5)
    AND ${findingScopeSql('finding', '$6', '$7', '$8')}
    AND ($9::text = '' OR EXISTS (
      SELECT 1 FROM loans AS searched_loan
       WHERE searched_loan.tenant_id = finding.tenant_id AND searched_loan.id = finding.loan_id
         AND searched_loan.loan_number ILIKE '%' || $9 || '%')
      OR EXISTS (
      SELECT 1 FROM payments AS searched_payment
       WHERE searched_payment.tenant_id = finding.tenant_id AND searched_payment.id = finding.payment_id
         AND searched_payment.receipt_number ILIKE '%' || $9 || '%')
      OR ($10::boolean AND EXISTS (
      SELECT 1 FROM clients AS searched_client
       WHERE searched_client.tenant_id = finding.tenant_id AND searched_client.id = finding.client_id
         AND concat_ws(' ', searched_client.first_name, searched_client.last_name) ILIKE '%' || $9 || '%')))`;
  const params = [
    input.tenantId,
    input.branchId,
    input.severity,
    input.reviewStatus,
    input.findingType,
    input.allowedBranchIds,
    input.assignedOnly,
    input.userId,
    input.search,
    input.canSeeClients
  ];
  const items = await client.query<ReconciliationFinding>(
    `SELECT finding.id,
            finding.finding_type AS "findingType",
            finding.severity,
            finding.branch_id AS "branchId",
            finding.client_id AS "clientId",
            CASE WHEN $10::boolean THEN NULLIF(btrim(
              COALESCE(customer.first_name, '') || ' '
              || COALESCE(customer.last_name, '')
            ), '') END AS "clientName",
            finding.loan_id AS "loanId",
            loan.loan_number AS "loanNumber",
            loan.currency,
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
     LIMIT $11 OFFSET $12`,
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
            finding.review_status AS "reviewStatus", finding.loan_id AS "loanId",
            finding.payment_id AS "paymentId", finding.branch_id AS "branchId"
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

/** Una excepción por su id, con las mismas columnas que el listado. */
export async function findingDetail(
  client: PoolClient,
  input: { tenantId: string; findingId: string; canSeeClients: boolean }
): Promise<ReconciliationFinding & { resolutionReference: string | null }> {
  const result = await client.query(
    `SELECT finding.id, finding.finding_type AS "findingType", finding.severity,
            finding.branch_id AS "branchId", finding.client_id AS "clientId",
            CASE WHEN $3::boolean THEN NULLIF(btrim(
              COALESCE(customer.first_name, '') || ' ' || COALESCE(customer.last_name, '')
            ), '') END AS "clientName",
            finding.loan_id AS "loanId", loan.loan_number AS "loanNumber", loan.currency,
            finding.payment_id AS "paymentId",
            finding.expected_amount::text AS "expectedAmount",
            finding.found_amount::text AS "foundAmount",
            finding.difference_amount::text AS "differenceAmount",
            finding.detail, finding.detected_at AS "detectedAt",
            finding.operational_date::text AS "operationalDate",
            finding.review_status AS "reviewStatus",
            finding.reviewed_by AS "reviewedBy", reviewer.name AS "reviewedByName",
            finding.reviewed_at AS "reviewedAt", finding.review_notes AS "reviewNotes",
            finding.resolution_reference AS "resolutionReference"
       FROM financial_reconciliation_findings AS finding
       LEFT JOIN clients AS customer
         ON customer.tenant_id = finding.tenant_id AND customer.id = finding.client_id
       LEFT JOIN loans AS loan ON loan.tenant_id = finding.tenant_id AND loan.id = finding.loan_id
       LEFT JOIN users AS reviewer ON reviewer.id = finding.reviewed_by
      WHERE finding.tenant_id = $1 AND finding.id = $2`,
    [input.tenantId, input.findingId, input.canSeeClients]
  );
  return result.rows[0];
}

/** Lo que una excepción tiene detrás: el cobro, su préstamo y su recibo. */
export async function findingPayment(client: PoolClient, tenantId: string, paymentId: string) {
  const result = await client.query(
    `SELECT payment.id, payment.receipt_number AS "receiptNumber",
            payment.amount::text AS amount, payment.currency, payment.method,
            payment.status, payment.payment_date AS "paymentDate",
            payment.operational_date::text AS "operationalDate",
            payment.reference, recorder.name AS "recordedBy",
            payment.voided_at AS "voidedAt"
       FROM payments AS payment
       JOIN users AS recorder ON recorder.id = payment.recorded_by
      WHERE payment.tenant_id = $1 AND payment.id = $2`,
    [tenantId, paymentId]
  );
  return result.rows[0] ?? null;
}

/**
 * Historial de la excepción: cada revisión y cada nota de investigación, con
 * quién y cuándo. Sale de la bitácora, que es de solo añadir para la
 * aplicación (147): no hay otra copia que pueda divergir.
 */
export async function findingHistory(client: PoolClient, tenantId: string, findingId: string) {
  const result = await client.query(
    `SELECT entry.id, entry.action, entry.created_at AS "createdAt",
            actor.name AS "actorName", entry.metadata
       FROM audit_logs AS entry
       LEFT JOIN users AS actor ON actor.id = entry.user_id
      WHERE entry.tenant_id = $1
        AND entry.entity_type = 'reconciliation-finding'
        AND entry.entity_id::text = $2::text
      ORDER BY entry.created_at, entry.id`,
    [tenantId, findingId]
  );
  return result.rows.map((row) => ({
    id: row.id as string,
    action: row.action as string,
    createdAt: row.createdAt as string,
    actorName: (row.actorName as string | null) ?? null,
    from: (row.metadata?.from as string | undefined) ?? null,
    to: (row.metadata?.to as string | undefined) ?? null,
    notes: (row.metadata?.notes as string | undefined) ?? null,
    resolutionReference: (row.metadata?.resolutionReference as string | undefined) ?? null
  }));
}

export type ResolutionReference = { id: string; kind: 'REVERSAL' | 'JOURNAL_ENTRY'; label: string; at: string };

/**
 * Reversos que pueden explicar la excepción: los del propio cobro y los de
 * los cobros y desembolsos de su préstamo. Solo lectura.
 */
export async function resolutionCandidates(
  client: PoolClient,
  tenantId: string,
  input: { paymentId: string | null; loanId: string | null }
): Promise<ResolutionReference[]> {
  if (!input.paymentId && !input.loanId) return [];
  const result = await client.query(
    `SELECT reversal.id, reversal.operation_type AS "operationType",
            reversal.compensating_reference AS "compensatingReference",
            reversal.reversed_at AS "reversedAt",
            payment.receipt_number AS "receiptNumber"
       FROM financial_reversals AS reversal
       LEFT JOIN payments AS payment
         ON reversal.operation_type = 'PAYMENT'
        AND payment.tenant_id = reversal.tenant_id AND payment.id = reversal.operation_id
       LEFT JOIN loan_disbursements AS disbursement
         ON reversal.operation_type = 'DISBURSEMENT'
        AND disbursement.tenant_id = reversal.tenant_id AND disbursement.id = reversal.operation_id
      WHERE reversal.tenant_id = $1
        AND (reversal.operation_id = $2::uuid
          OR ($3::uuid IS NOT NULL AND (payment.loan_id = $3::uuid OR disbursement.loan_id = $3::uuid)))
      ORDER BY reversal.reversed_at DESC
      LIMIT 50`,
    [tenantId, input.paymentId, input.loanId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    kind: 'REVERSAL' as const,
    label: row.operationType === 'PAYMENT'
      ? `Anulación del cobro ${row.receiptNumber ?? ''}`.trim()
      : row.operationType === 'DISBURSEMENT' ? 'Reverso del desembolso' : 'Reverso',
    at: row.reversedAt
  }));
}

/**
 * Una resolución cita un reverso o un asiento que existe en la empresa. Antes
 * se aceptaba cualquier identificador: «resuelto» podía apuntar a nada.
 */
export async function resolutionReference(
  client: PoolClient, tenantId: string, referenceId: string
): Promise<ResolutionReference | null> {
  const reversal = await client.query(
    `SELECT reversal.id, reversal.operation_type AS "operationType", reversal.reversed_at AS at,
            payment.receipt_number AS "receiptNumber"
       FROM financial_reversals AS reversal
       LEFT JOIN payments AS payment
         ON reversal.operation_type = 'PAYMENT'
        AND payment.tenant_id = reversal.tenant_id AND payment.id = reversal.operation_id
      WHERE reversal.tenant_id = $1 AND reversal.id = $2`,
    [tenantId, referenceId]
  );
  if (reversal.rowCount) {
    const row = reversal.rows[0];
    return {
      id: row.id, kind: 'REVERSAL', at: row.at,
      label: row.operationType === 'PAYMENT'
        ? `Anulación del cobro ${row.receiptNumber ?? ''}`.trim()
        : row.operationType === 'DISBURSEMENT' ? 'Reverso del desembolso' : 'Reverso'
    };
  }
  const entry = await client.query(
    `SELECT entry.id, entry.entry_number AS "entryNumber", entry.description, entry.created_at AS at
       FROM accounting_journal_entries AS entry
      WHERE entry.tenant_id = $1 AND entry.id = $2 AND entry.status IN ('POSTED', 'REVERSED')`,
    [tenantId, referenceId]
  );
  if (entry.rowCount) {
    const row = entry.rows[0];
    return {
      id: row.id, kind: 'JOURNAL_ENTRY', at: row.at,
      label: row.entryNumber ? `Asiento ${row.entryNumber}` : 'Asiento contable'
    };
  }
  return null;
}

/**
 * Cobros que parecen el mismo registrado dos veces: mismo préstamo, importe,
 * moneda y forma de pago, confirmados, con menos de `windowMinutes` entre uno
 * y otro. Es una señal para investigar, no una conclusión: nada se anula
 * aquí; la anulación sigue su flujo con su permiso y su motivo.
 */
export async function duplicatePaymentCandidates(
  client: PoolClient,
  input: {
    tenantId: string; windowMinutes: number; from: string | null; to: string | null;
    canSeeClients: boolean; page: number; limit: number;
  } & FindingScope
) {
  const result = await client.query(
    `WITH candidate AS (
       SELECT first.id AS "firstId", second.id AS "secondId",
              first.loan_id AS "loanId", first.amount::text AS amount, first.currency,
              first.method, first.receipt_number AS "firstReceipt",
              second.receipt_number AS "secondReceipt",
              first.created_at AS "firstAt", second.created_at AS "secondAt",
              first.operational_date::text AS "operationalDate",
              first_recorder.name AS "firstRecordedBy", second_recorder.name AS "secondRecordedBy",
              (first.reference IS NOT NULL AND first.reference = second.reference) AS "sameReference"
         FROM payments AS first
         JOIN payments AS second
           ON second.tenant_id = first.tenant_id AND second.loan_id = first.loan_id
          AND second.amount = first.amount AND second.currency = first.currency
          AND second.method = first.method AND second.status = 'CONFIRMED'
          AND second.created_at > first.created_at
          AND second.created_at <= first.created_at + make_interval(mins => $2::int)
         JOIN users AS first_recorder ON first_recorder.id = first.recorded_by
         JOIN users AS second_recorder ON second_recorder.id = second.recorded_by
        WHERE first.tenant_id = $1 AND first.status = 'CONFIRMED'
          AND ($3::date IS NULL OR first.operational_date >= $3::date)
          AND ($4::date IS NULL OR first.operational_date <= $4::date)
     )
     SELECT candidate.*, loan.loan_number AS "loanNumber",
            CASE WHEN $8::boolean THEN concat_ws(' ', customer.first_name, customer.last_name) END AS "clientName",
            count(*) OVER()::int AS "totalCount"
       FROM candidate
       JOIN loans AS loan ON loan.tenant_id = $1 AND loan.id = candidate."loanId"
       JOIN clients AS customer ON customer.tenant_id = $1 AND customer.id = loan.client_id
      WHERE (cardinality($5::uuid[]) = 0 OR loan.servicing_branch_id = ANY($5::uuid[]))
        AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      ORDER BY candidate."secondAt" DESC, candidate."secondId"
      LIMIT $9 OFFSET $10`,
    [
      input.tenantId, input.windowMinutes, input.from, input.to,
      input.allowedBranchIds, input.assignedOnly, input.userId, input.canSeeClients,
      input.limit, (input.page - 1) * input.limit
    ]
  );
  const total = result.rows[0]?.totalCount ?? 0;
  return { items: result.rows.map(({ totalCount: _t, ...row }) => row), total };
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
