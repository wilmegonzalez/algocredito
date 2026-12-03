import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { findingScopeSql } from '../reconciliation/reconciliation.repository.js';

export const operationsRepository = repository;

export type JobStatus =
  'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';

/**
 * Encola un trabajo.
 *
 * La clave de idempotencia es lo que impide que pulsar dos veces "exportar"
 * genere dos exportaciones: la segunda llamada devuelve el trabajo que ya
 * existía en vez de crear otro.
 */
export async function enqueueJob(
  client: PoolClient,
  input: {
    tenantId: string;
    jobType: string;
    payload: Record<string, unknown>;
    idempotencyKey: string;
    requestedBy: string;
    maxAttempts?: number;
  }
): Promise<{ id: string; status: JobStatus; created: boolean }> {
  const inserted = await client.query<{ id: string; status: JobStatus }>(
    `INSERT INTO background_jobs (
       tenant_id, job_type, payload, idempotency_key, requested_by, max_attempts
     ) VALUES ($1,$2,$3::jsonb,$4,$5,$6)
     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
     RETURNING id, status`,
    [
      input.tenantId,
      input.jobType,
      JSON.stringify(input.payload),
      input.idempotencyKey,
      input.requestedBy,
      input.maxAttempts ?? 3
    ]
  );
  if (inserted.rowCount) {
    return { ...inserted.rows[0]!, created: true };
  }
  const existing = await client.query<{ id: string; status: JobStatus }>(
    `SELECT id, status FROM background_jobs
     WHERE tenant_id = $1 AND idempotency_key = $2`,
    [input.tenantId, input.idempotencyKey]
  );
  return { ...existing.rows[0]!, created: false };
}

export async function jobs(
  client: PoolClient,
  input: {
    tenantId: string;
    status: JobStatus | '';
    jobType: string;
    page: number;
    limit: number;
  }
) {
  const filters = `
    job.tenant_id = $1
    AND job.job_type <> 'REPORT_EXPORT'
    AND ($2::text = '' OR job.status = $2)
    AND ($3::text = '' OR job.job_type = $3)`;
  const params = [input.tenantId, input.status, input.jobType];
  const items = await client.query(
    `SELECT job.id, job.job_type AS "jobType", job.status, job.progress,
            job.attempts, job.max_attempts AS "maxAttempts",
            job.last_error AS "lastError", job.result,
            job.created_at AS "createdAt", job.started_at AS "startedAt",
            job.finished_at AS "finishedAt",
            job.available_at AS "availableAt",
            requester.name AS "requestedByName"
     FROM background_jobs AS job
     LEFT JOIN users AS requester ON requester.id = job.requested_by
     WHERE ${filters}
     ORDER BY job.created_at DESC
     LIMIT $4 OFFSET $5`,
    [...params, input.limit, (input.page - 1) * input.limit]
  );
  const total = await client.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM background_jobs AS job
     WHERE ${filters}`,
    params
  );
  return { items: items.rows, total: total.rows[0]!.total };
}

export async function jobById(
  client: PoolClient,
  tenantId: string,
  jobId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT id, job_type AS "jobType", status, attempts,
            max_attempts AS "maxAttempts"
     FROM background_jobs
     WHERE tenant_id = $1 AND id = $2 AND job_type <> 'REPORT_EXPORT'
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, jobId]
  );
  return result.rows[0] ?? null;
}

export async function cancelJob(
  client: PoolClient,
  tenantId: string,
  jobId: string
) {
  const result = await client.query(
    `UPDATE background_jobs
     SET status = 'CANCELED', finished_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' AND job_type <> 'REPORT_EXPORT'
     RETURNING id, status`,
    [tenantId, jobId]
  );
  return result.rows[0] ?? null;
}

export async function jobSummary(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'PENDING')::int AS pending,
       COUNT(*) FILTER (WHERE status = 'RUNNING')::int AS running,
       COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed,
       COUNT(*) FILTER (
         WHERE status = 'SUCCEEDED'
           AND finished_at >= CURRENT_TIMESTAMP - interval '24 hours'
       )::int AS "succeededLast24Hours"
     FROM background_jobs WHERE tenant_id = $1 AND job_type <> 'REPORT_EXPORT'`,
    [tenantId]
  );
  return result.rows[0];
}

// ---------------------------------------------------------------------------
// Alertas operativas
// ---------------------------------------------------------------------------

export async function raiseAlert(
  client: PoolClient,
  input: {
    tenantId: string | null;
    code: string;
    severity: 'INFO' | 'WARNING' | 'CRITICAL';
    title: string;
    detail: Record<string, unknown>;
    fingerprint: string;
  }
): Promise<string> {
  const result = await client.query<{ id: string }>(
    `SELECT raise_operational_alert_068(
       $1::uuid, $2, $3, $4, $5::jsonb, $6
     ) AS id`,
    [
      input.tenantId,
      input.code,
      input.severity,
      input.title,
      JSON.stringify(input.detail),
      input.fingerprint
    ]
  );
  return result.rows[0]!.id;
}

/**
 * Alertas visibles para una empresa.
 *
 * `includePlatformAlerts` decide si además de las suyas ve las de plataforma
 * (`tenant_id` nulo: respaldos, migraciones, restauración sin probar). En
 * despliegue on-premises la empresa administra su propio servidor y sí debe
 * verlas; en la nube esas alertas son de la infraestructura del proveedor y
 * el cliente no puede hacer nada con ellas.
 */
export async function alerts(
  client: PoolClient,
  input: {
    tenantId: string;
    severity: string;
    status: string;
    limit: number;
    includePlatformAlerts: boolean;
  }
) {
  const result = await client.query(
    `SELECT alert.id, alert.alert_code AS "alertCode", alert.severity,
            alert.title, alert.detail, alert.status, alert.occurrences,
            alert.first_seen_at AS "firstSeenAt",
            alert.last_seen_at AS "lastSeenAt",
            alert.acknowledged_at AS "acknowledgedAt",
            acknowledger.name AS "acknowledgedByName"
     FROM operational_alerts AS alert
     LEFT JOIN users AS acknowledger ON acknowledger.id = alert.acknowledged_by
     WHERE (
             alert.tenant_id = $1
             OR ($5::boolean AND alert.tenant_id IS NULL)
           )
       AND ($2::text = '' OR alert.severity = $2)
       AND ($3::text = '' OR alert.status = $3)
     ORDER BY
       CASE alert.severity
         WHEN 'CRITICAL' THEN 1 WHEN 'WARNING' THEN 2 ELSE 3
       END,
       alert.last_seen_at DESC
     LIMIT $4`,
    [
      input.tenantId,
      input.severity,
      input.status,
      input.limit,
      input.includePlatformAlerts
    ]
  );
  return result.rows;
}

export async function acknowledgeAlert(
  client: PoolClient,
  input: {
    tenantId: string;
    alertId: string;
    actorId: string;
    resolve: boolean;
    includePlatformAlerts: boolean;
  }
) {
  const result = await client.query(
    `UPDATE operational_alerts
     SET status = CASE WHEN $4::boolean THEN 'RESOLVED' ELSE 'ACKNOWLEDGED' END,
         acknowledged_by = $3,
         acknowledged_at = CURRENT_TIMESTAMP,
         resolved_at = CASE
           WHEN $4::boolean THEN CURRENT_TIMESTAMP ELSE NULL
         END
     WHERE id = $2
       AND (tenant_id = $1 OR ($5::boolean AND tenant_id IS NULL))
       AND status <> 'RESOLVED'
     RETURNING id, status`,
    [
      input.tenantId,
      input.alertId,
      input.actorId,
      input.resolve,
      input.includePlatformAlerts
    ]
  );
  return result.rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// Centro de tareas pendientes
// ---------------------------------------------------------------------------

export type WorkItemGroup = {
  code: string;
  label: string;
  count: number;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  route: string;
  permission: string;
};

/**
 * Lo que le queda por hacer al usuario, contado en una sola consulta.
 *
 * Todo se filtra por empresa y por las sucursales que el usuario tiene
 * autorizadas: `$2` nulo significa "todas las suyas", y entonces se usa la
 * lista `$3`. Quien solo ve una sucursal no descubre trabajo de otra.
 *
 * Los permisos NO se comprueban aquí: el servicio descarta después los grupos
 * que el usuario no puede ver. Contar de una vez evita una consulta por
 * grupo, que era el patrón que se quería impedir.
 */
export async function pendingWork(
  client: PoolClient,
  input: {
    tenantId: string;
    branchId: string | null;
    allowedBranchIds: string[];
    userId: string;
    operationalDate: string;
    includePlatformAlerts: boolean;
    assignedOnly?: boolean;
  }
) {
  /*
   * Los contadores se cuentan directamente, sin tabla derivada intermedia.
   *
   * Antes esta consulta armaba `visible_loans` y `visible_clients` en un
   * `WITH` y las consultaba siete veces. Al referenciarse más de una vez,
   * PostgreSQL las materializa: construía una copia de los 30 000 préstamos
   * de la empresa en disco y la recorría entera siete veces, una por
   * contador. Medido: 268,7 ms para pintar unas cifras del panel de inicio.
   *
   * Escribiendo el alcance como condiciones, cada contador entra por el
   * índice que le corresponde —`idx_loans_tenant_status` para los estados,
   * `idx_installments_pending_amounts_086` para las cuotas— y no lee filas que
   * no va a contar.
   *
   * Los filtros son exactamente los mismos; lo que cambia es dónde se
   * escriben.
   */
  const loanScope = `
         AND ($7::boolean = false OR loan.assigned_to = $5::uuid)
         AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
         AND (
           cardinality($3::uuid[]) = 0
           OR loan.servicing_branch_id = ANY($3::uuid[])
         )`;
  const clientScope = `
         AND ($7::boolean = false OR customer.assigned_to = $5::uuid OR EXISTS (
           SELECT 1 FROM loans scoped_loan WHERE scoped_loan.tenant_id = customer.tenant_id
             AND scoped_loan.client_id = customer.id AND scoped_loan.assigned_to = $5::uuid))
         AND ($2::uuid IS NULL OR customer.servicing_branch_id = $2::uuid)
         AND (
           cardinality($3::uuid[]) = 0
           OR customer.servicing_branch_id = ANY($3::uuid[])
         )`;
  /* Una reestructuración cancela el préstamo de origen sin desactivar sus
     cuotas: sin este filtro se reclamaría una deuda ya sustituida, contada
     además dos veces. */
  // Sin `::text`: el cast esconde las estadísticas del enum. Ver la nota
  // en LIVE_LOAN_STATUSES_SQL.
  const liveLoan = `AND loan.status IN (${LIVE_LOAN_STATUSES_SQL})`;
  /** Cuántos préstamos de la empresa hay en un estado dado. */
  const loansInStatus = (status: string) => `
       (
         SELECT COUNT(*)::int FROM loans AS loan
         WHERE loan.tenant_id = $1
           AND loan.status = '${status}'${loanScope}
       )`;
  const result = await client.query(
    `SELECT
       (
         SELECT cash_module_enabled
         FROM organizations
         WHERE id = $1
       ) AS "cashModuleEnabled",
       (
         SELECT COUNT(*)::int FROM clients AS customer
         WHERE customer.tenant_id = $1
           AND customer.approval_status = 'PENDING_APPROVAL'${clientScope}
       ) AS "clientsPendingApproval",
       ${loansInStatus('PENDING_APPROVAL')} AS "loansPendingApproval",
       ${loansInStatus('APPROVED_PENDING_DOCUMENTS')} AS "loansPendingDocuments",
       ${loansInStatus('READY_FOR_DISBURSEMENT')} AS "loansPendingDisbursement",
       (
         SELECT COUNT(*)::int
         FROM installments AS installment
         JOIN loans AS loan
           ON loan.tenant_id = installment.tenant_id
          AND loan.id = installment.loan_id
          ${liveLoan}${loanScope}
         WHERE installment.tenant_id = $1
           AND installment.is_active = true
           AND installment.status <> 'PAID'
           AND installment.total_amount > installment.paid_amount
           AND installment.due_date < $4::date
       ) AS "overdueInstallments",
       (
         SELECT COUNT(*)::int
         FROM installments AS installment
         JOIN loans AS loan
           ON loan.tenant_id = installment.tenant_id
          AND loan.id = installment.loan_id
          ${liveLoan}${loanScope}
         WHERE installment.tenant_id = $1
           AND installment.is_active = true
           AND installment.status <> 'PAID'
           AND installment.total_amount > installment.paid_amount
           AND installment.due_date BETWEEN $4::date AND ($4::date + 7)
       ) AS "upcomingInstallments",
       (
         SELECT COUNT(*)::int
         FROM payment_promises AS promise
         JOIN loans AS loan
           ON loan.tenant_id = promise.tenant_id
          AND loan.id = promise.loan_id
          ${liveLoan}${loanScope}
         WHERE promise.tenant_id = $1
           AND promise.status = 'OPEN'
           AND promise.promised_date < $4::date
       ) AS "brokenPromises",
       (
         SELECT COUNT(*)::int
         FROM payment_promises AS promise
         JOIN loans AS loan
           ON loan.tenant_id = promise.tenant_id
          AND loan.id = promise.loan_id
          ${liveLoan}${loanScope}
         WHERE promise.tenant_id = $1
           AND promise.status = 'OPEN'
           AND promise.promised_date BETWEEN $4::date AND ($4::date + 3)
       ) AS "upcomingPromises",
       (
         SELECT COUNT(*)::int FROM cash_sessions AS session
         WHERE session.tenant_id = $1
           AND session.status IN ('OPEN', 'REOPENED')
           AND ($2::uuid IS NULL OR session.branch_id = $2::uuid)
           AND session.responsible_user_id = $5::uuid
       ) AS "myOpenCashSessions",
       (
         SELECT COUNT(*)::int FROM cash_sessions AS session
         WHERE session.tenant_id = $1
           AND session.status IN ('SUBMITTED', 'UNDER_REVIEW')
           AND ($2::uuid IS NULL OR session.branch_id = $2::uuid)
       ) AS "cashSessionsToReview",
       (
         SELECT COUNT(*)::int FROM cash_reconciliation_differences AS difference
         WHERE difference.tenant_id = $1
           AND difference.status NOT IN ('RESOLVED', 'ACCEPTED')
           AND ($2::uuid IS NULL OR difference.branch_id = $2::uuid)
       ) AS "unresolvedDifferences",
       (
         SELECT COUNT(*)::int FROM financial_reconciliation_findings AS finding
         WHERE finding.tenant_id = $1
           AND finding.review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')
           AND finding.severity = 'CRITICAL'
           AND ($2::uuid IS NULL OR finding.branch_id = $2::uuid)
           AND ${findingScopeSql('finding', '$3', '$7', '$5')}
       ) AS "criticalFindings",
       (
         SELECT COUNT(*)::int FROM background_jobs
         WHERE tenant_id = $1 AND status = 'FAILED' AND job_type <> 'REPORT_EXPORT'
       ) AS "failedJobs",
       (
         SELECT COUNT(*)::int FROM memberships AS membership
         WHERE membership.tenant_id = $1
           AND membership.is_active = true
           AND NOT EXISTS (
             SELECT 1 FROM user_branch_assignments AS assignment
             WHERE assignment.tenant_id = membership.tenant_id
               AND assignment.user_id = membership.user_id
               AND assignment.revoked_at IS NULL
           )
       ) AS "usersWithoutBranch",
       (
         SELECT COUNT(*)::int FROM operational_alerts
         WHERE (tenant_id = $1 OR ($6::boolean AND tenant_id IS NULL))
           AND status = 'OPEN' AND severity = 'CRITICAL'
       ) AS "criticalAlerts"`,
    [
      input.tenantId,
      input.branchId,
      input.allowedBranchIds,
      input.operationalDate,
      input.userId,
      input.includePlatformAlerts,
      input.assignedOnly ?? false
    ]
  );
  return result.rows[0] as Record<string, number | boolean>;
}
