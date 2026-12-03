import { reportRiskAvailable } from './report-risk-evidence.js';
import { recoveryActive } from './report-risk-recovery.js';
import type { PoolClient } from 'pg';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { annotateWorkerContext, isShutdownNoise, startWorkerLoop, workersAreStopping } from '../../shared/worker-lifecycle.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import { allocationPaidSql } from '../portfolio-aging/portfolio-aging.repository.js';
import { reportsRepository } from './reports.repository.js';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function collectionCohortsAvailable(client: PoolClient) {
  const { rows } = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_collection_results') IS NOT NULL AS available"
  );
  return rows[0]?.available === true;
}

export async function recordCollectionBoundary(client: PoolClient, tenantId: string, date: string, observedAt: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('report-collection:'||$1,0))", [tenantId]);
  const boundary = await client.query(`
    INSERT INTO report_collection_boundaries (tenant_id,boundary_date,observed_at)
    SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM report_collection_methods
      WHERE tenant_id=$1 AND status='APPROVED' AND effective_on<=$2::date)
    ON CONFLICT DO NOTHING
  `, [tenantId, date, observedAt]);
  if (!boundary.rowCount) return false;

  await client.query(`
    WITH paid AS (${allocationPaidSql('$1')}), opening AS (
      INSERT INTO report_collection_obligations
        (tenant_id,opens_on,installment_id,loan_id,branch_id,product_id,assigned_to,currency,due_on,principal)
      SELECT i.tenant_id,$2::date,i.id,l.id,l.servicing_branch_id,l.product_id,l.assigned_to,l.currency,
        i.due_date,i.principal_amount-coalesce(paid.principal_paid,0)
      FROM installments i JOIN loans l ON (l.tenant_id,l.id)=(i.tenant_id,i.loan_id)
      LEFT JOIN paid ON paid.installment_id=i.id
      WHERE i.tenant_id=$1 AND i.is_active AND l.status::text IN (${LIVE_LOAN_STATUSES_SQL})
        AND i.due_date<($2::date+interval '1 year')::date AND i.principal_amount>coalesce(paid.principal_paid,0)
        AND EXISTS (SELECT 1 FROM loan_disbursements d WHERE (d.tenant_id,d.loan_id)=(l.tenant_id,l.id)
          AND d.status='CONFIRMED' AND d.operational_date<=$2::date)
        AND NOT EXISTS (SELECT 1 FROM loan_charge_offs c WHERE (c.tenant_id,c.loan_id)=(l.tenant_id,l.id) AND c.status='APPLIED')
    ), opening_receipts AS (
      INSERT INTO report_collection_open_receipts(tenant_id,opens_on,payment_id)
      SELECT tenant_id,$2::date,id FROM payments
      WHERE tenant_id=$1 AND operational_date>=$2::date
    ), candidates AS (
      SELECT 'MONTHLY' AS grain,($2::date-interval '1 month')::date AS starts_on
      UNION ALL SELECT 'QUARTERLY',($2::date-interval '3 months')::date
        WHERE $2::date=date_trunc('quarter',$2::date::timestamp)::date
      UNION ALL SELECT 'ANNUAL',($2::date-interval '1 year')::date
        WHERE $2::date=date_trunc('year',$2::date::timestamp)::date
    ), periods AS (
      SELECT c.*,b.observed_at,m.version
      FROM candidates c JOIN report_collection_boundaries b ON b.tenant_id=$1 AND b.boundary_date=c.starts_on
      JOIN LATERAL (SELECT version FROM report_collection_methods
        WHERE tenant_id=$1 AND status='APPROVED' AND effective_on<=c.starts_on AND decided_at<=b.observed_at
        ORDER BY effective_on DESC LIMIT 1) m ON true
    ), obligations AS (
      SELECT p.grain,p.starts_on,p.observed_at,p.version,o.*
      FROM periods p JOIN report_collection_obligations o ON o.tenant_id=$1 AND o.opens_on=p.starts_on
      WHERE o.due_on<$2::date
    ), receipt_facts AS (
      SELECT p.grain,a.installment_id,r.loan_id,
        r.operational_date,r.classification,r.status,
        a.principal_amount
      FROM periods p JOIN payments r ON r.tenant_id=$1
        AND r.operational_date>=p.starts_on AND r.operational_date<$2::date
        AND NOT EXISTS (SELECT 1 FROM report_collection_open_receipts prior
          WHERE (prior.tenant_id,prior.opens_on,prior.payment_id)=($1,p.starts_on,r.id))
      JOIN payment_allocations a ON (a.tenant_id,a.payment_id)=(r.tenant_id,r.id)
      WHERE a.principal_amount>0 AND NOT EXISTS (
        SELECT 1 FROM loan_charge_offs c WHERE (c.tenant_id,c.loan_id)=(r.tenant_id,r.loan_id)
          AND c.status='APPLIED' AND c.decided_at<=r.created_at
      )
    ), unlinked AS (
      SELECT DISTINCT grain,loan_id FROM receipt_facts WHERE installment_id IS NULL
        AND status='CONFIRMED' AND classification<>'PRINCIPAL_PREPAYMENT'
    ), amounts AS (
      SELECT o.grain,o.installment_id,
        coalesce(sum(r.principal_amount) FILTER (WHERE r.status='CONFIRMED'
          AND r.operational_date>=o.due_on AND r.classification<>'PRINCIPAL_PREPAYMENT'),0) AS recovered,
        coalesce(sum(r.principal_amount) FILTER (WHERE r.status='CONFIRMED'
          AND (r.operational_date<o.due_on OR r.classification='PRINCIPAL_PREPAYMENT')),0) AS advance,
        coalesce(sum(r.principal_amount) FILTER (WHERE r.status='VOIDED'),0) AS reversed
      FROM obligations o JOIN receipt_facts r ON r.grain=o.grain AND r.installment_id=o.installment_id AND r.loan_id=o.loan_id
      GROUP BY o.grain,o.installment_id
    )
    INSERT INTO report_collection_results
      (tenant_id,opens_on,closes_on,grain,method_version,installment_id,loan_id,branch_id,
       product_id,assigned_to,currency,overdue,principal,recovered,advance,reversed,workout,charged_off,incomplete)
    SELECT o.tenant_id,o.opens_on,$2::date,o.grain,o.version,o.installment_id,o.loan_id,o.branch_id,
      o.product_id,o.assigned_to,o.currency,o.due_on<o.opens_on,o.principal,least(o.principal,coalesce(a.recovered,0)),
      coalesce(a.advance,0),coalesce(a.reversed,0),
      EXISTS (SELECT 1 FROM loan_workouts w WHERE w.tenant_id=$1 AND w.source_loan_id=o.loan_id
        AND w.applied_at>=o.observed_at AND w.status='APPLIED'),
      EXISTS (SELECT 1 FROM loan_charge_offs c WHERE c.tenant_id=$1 AND c.loan_id=o.loan_id AND c.status='APPLIED'),
      u.loan_id IS NOT NULL OR i.id IS NULL OR NOT i.is_active OR i.due_date<>o.due_on
        OR coalesce(a.recovered,0)>o.principal
    FROM obligations o LEFT JOIN amounts a USING (grain,installment_id)
    LEFT JOIN unlinked u ON u.grain=o.grain AND u.loan_id=o.loan_id
    LEFT JOIN installments i ON (i.tenant_id,i.id)=(o.tenant_id,o.installment_id)
  `, [tenantId, date]);
  await client.query(`INSERT INTO audit_logs(tenant_id,action,entity_type,metadata)
    VALUES ($1,'REPORT_COLLECTION_BOUNDARY_OBSERVED','report-collection-cohort',jsonb_build_object('date',$2::text))`, [tenantId,date]);
  return true;
}

export function startCollectionCohortWorker(): () => Promise<void> {
  const loop = startWorkerLoop({ name: 'report-collection-cohorts', intervalMs: 60 * 60_000, async run() {
    const tenants = await reportsRepository.query<{ id: string }>(`
      SELECT id FROM organizations WHERE is_active
        AND extract(day FROM (statement_timestamp() AT TIME ZONE timezone)::date)=1
        AND to_regclass('public.report_collection_results') IS NOT NULL
      ORDER BY id
    `);
    for (const { id } of tenants.rows) {
      if (workersAreStopping()) break;
      annotateWorkerContext({ tenantId: id });
      try {
        await reportsRepository.withTenant(id, async client => {
          const { rows } = await client.query<{ date: string; time: string }>(`
            SELECT (statement_timestamp() AT TIME ZONE timezone)::date::text AS date, statement_timestamp()::text AS time
            FROM organizations WHERE id=$1 AND is_active
              AND extract(day FROM (statement_timestamp() AT TIME ZONE timezone)::date)=1
          `, [id]);
          if (rows[0]) await recordCollectionBoundary(client,id,rows[0].date,rows[0].time);
        });
      } catch (error) {
        if (isShutdownNoise(error)) break;
        if (isDatabaseUnavailable(error)) throw error;
        console.error(JSON.stringify({ event: 'report.collections.capture_failed', tenantId: id }));
      }
    }
  } });
  return () => loop.stop();
}

export async function readCollectionCohorts(client: PoolClient, tenantId: string, filter: DetailedReportFilters,
  page: number, limit: number, canReadRecovery = false) {
  if (!await collectionCohortsAvailable(client)) return {
    rows: [], total: 0, summary: [{ label: 'Fuente institucional', value: 'Requiere el esquema 220', type: 'text' as const }]
  };
  const verified = canReadRecovery && await reportRiskAvailable(client);
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId, filter.status || 'MONTHLY'];
  const source = `WITH report_rows AS (
    SELECT r.opens_on::text AS "opensOn",(r.closes_on-1)::text AS "endsOn",r.method_version AS "methodVersion",
      r.currency, count(*)::int AS obligations,
      to_char(max(opening.observed_at) AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') || ' UTC' AS "openingObservedAt",
      to_char(max(closing.observed_at) AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') || ' UTC' AS "closingObservedAt",
      coalesce(sum(r.principal) FILTER (WHERE r.overdue),0) AS "openingOverdue",
      coalesce(sum(r.principal) FILTER (WHERE NOT r.overdue),0) AS "newDue",
      coalesce(sum(r.recovered) FILTER (WHERE r.overdue),0) AS "overdueRecovered",
      coalesce(sum(r.recovered) FILTER (WHERE NOT r.overdue),0) AS "dueRecovered",
      ${verified ? 'coalesce(sum(cross_loan.amount),0)' : 'NULL::numeric'} AS "crossLoanRecovery",
      sum(r.advance) AS advance,sum(r.reversed) AS reversed,
      count(*) FILTER (WHERE r.workout)::int AS workouts,
      count(*) FILTER (WHERE r.charged_off)::int AS "chargedOff",
      count(*) FILTER (WHERE r.incomplete)::int AS incomplete,
      round(coalesce(sum(r.principal) FILTER (WHERE NOT r.incomplete),0)*100/nullif(sum(r.principal),0),2) AS "evidenceCoverage",
      CASE WHEN NOT bool_or(r.incomplete) THEN round(sum(r.recovered) FILTER (WHERE r.overdue)*100
        /nullif(sum(r.principal) FILTER (WHERE r.overdue),0),2) END AS "recoveryRate",
      CASE WHEN NOT bool_or(r.incomplete) THEN round(sum(r.recovered)*100/nullif(sum(r.principal),0),2) END AS effectiveness
    FROM report_collection_results r JOIN loans l ON (l.tenant_id,l.id)=(r.tenant_id,r.loan_id)
    JOIN report_collection_boundaries opening ON (opening.tenant_id,opening.boundary_date)=(r.tenant_id,r.opens_on)
    JOIN report_collection_boundaries closing ON (closing.tenant_id,closing.boundary_date)=(r.tenant_id,r.closes_on)
    ${verified ? `LEFT JOIN LATERAL (
      SELECT sum(e.amount) AS amount FROM report_risk_evidence_229 e
      JOIN payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id)
      JOIN organizations org ON org.id=e.tenant_id
      JOIN loans d ON (d.tenant_id,d.id)=(p.tenant_id,p.loan_id)
      JOIN clients c ON (c.tenant_id,c.id)=(l.tenant_id,l.client_id)
      WHERE NOT c.is_anonymized AND NOT c.is_archived AND (e.tenant_id,e.origin_installment_id,e.currency)=(r.tenant_id,r.installment_id,r.currency)
        AND ${recoveryActive('e','r.closes_on-1','closing.observed_at')}
        AND p.operational_date>=r.opens_on AND p.operational_date<r.closes_on
        AND (p.status='CONFIRMED' OR (p.voided_at AT TIME ZONE org.timezone)::date>=r.closes_on)
        AND ($4::uuid IS NULL OR ($4=p.collection_branch_id AND $4=d.servicing_branch_id))
        AND (NOT $7::boolean OR d.assigned_to=$8)
    ) cross_loan ON true` : ''}
    WHERE r.tenant_id=$1 AND r.opens_on>=$2::date AND r.closes_on-1<=$3::date AND r.grain=$9
      AND ($4::uuid IS NULL OR (r.branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR r.product_id=$5)
      AND ($6::uuid IS NULL OR r.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
    GROUP BY r.opens_on,r.closes_on,r.method_version,r.currency
  )`;
  const { rows } = await client.query(`${source} SELECT *,count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY "opensOn" DESC,currency LIMIT $10 OFFSET $11`, [...args,limit,(page-1)*limit]);
  const total = rows[0]?.__total ?? (page>1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`,args)).rows[0]?.total ?? 0 : 0);
  return { rows: rows.map(({ __total: _total, ...row }) => row), total, summary: total ? [] : [
    { label: 'Cobertura', value: 'Sin cohortes cerradas y verificables para el rango y alcance seleccionados.', type: 'text' as const }
  ] };
}
