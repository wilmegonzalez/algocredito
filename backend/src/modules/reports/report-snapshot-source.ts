import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readPortfolioSnapshotComparison(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number | null, migrations: boolean
) {
  const selected = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId];
  const evidence = await client.query<{ date: string }>(`
    SELECT snapshot_date::text AS date
    FROM portfolio_aging_snapshot_runs
    WHERE tenant_id=$1 AND status='COMPLETED' AND snapshot_date IN ($2::date,$3::date) ORDER BY snapshot_date
  `, selected.slice(0, 3));
  if (filter.from >= filter.to || filter.to > filter.operationalDate || evidence.rows.length !== 2) {
    return { total: 0, rows: [], summary: [
      { label: 'Cortes disponibles', value: evidence.rows.length, type: 'integer' as const }
    ] };
  }

  // Both the snapshot's branch and the loan's current authorization must allow
  // the read. The same currently authorized universe applies to both cuts.
  const scope = `WITH observed AS (
    SELECT s.snapshot_date,s.loan_id,s.currency,s.client_id,s.principal_balance,s.days_overdue,
      s.servicing_branch_id AS branch_id
    FROM portfolio_aging_snapshot_loans s
    JOIN portfolio_aging_snapshot_runs r ON r.tenant_id=s.tenant_id AND r.id=s.snapshot_run_id
      AND r.snapshot_date=s.snapshot_date AND r.status='COMPLETED'
    JOIN loans l ON l.tenant_id=s.tenant_id AND l.id=s.loan_id
    WHERE s.tenant_id=$1 AND s.snapshot_date IN ($2::date,$3::date)
      AND ($4::uuid IS NULL OR (s.servicing_branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR s.product_id=$5)
      AND ($6::uuid IS NULL OR s.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
  )`;
  const projection = migrations ? `
    SELECT coalesce(opening.currency,closing.currency) AS currency,
      CASE WHEN opening.loan_id IS NULL THEN 'Sin observación'
        WHEN opening.days_overdue>0 THEN 'Con atraso' ELSE 'Al día' END AS "fromBucket",
      CASE WHEN closing.loan_id IS NULL THEN 'Sin observación'
        WHEN closing.days_overdue>0 THEN 'Con atraso' ELSE 'Al día' END AS "toBucket",
      count(*)::int AS loans,
      coalesce(sum(opening.principal_balance),0) AS "openingCapital",
      coalesce(sum(closing.principal_balance),0) AS "closingCapital",
      coalesce(sum(closing.principal_balance),0)-coalesce(sum(opening.principal_balance),0) AS "capitalChange"
    FROM (SELECT * FROM observed WHERE snapshot_date=$2::date) opening
    FULL JOIN (SELECT * FROM observed WHERE snapshot_date=$3::date) closing USING (loan_id,currency)
    GROUP BY 1,"fromBucket","toBucket"` : `
    SELECT b.name AS branch,observed.branch_id,observed.currency,
      coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$2::date),0) AS "openingCapital",
      coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$3::date),0) AS "closingCapital",
      coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$3::date),0)
        - coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$2::date),0) AS "capitalChange",
      round((coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$3::date),0)
        - coalesce(sum(principal_balance) FILTER (WHERE snapshot_date=$2::date),0))*100
        /nullif(sum(principal_balance) FILTER (WHERE snapshot_date=$2::date),0),2) AS growth,
      count(DISTINCT client_id) FILTER (WHERE snapshot_date=$2::date)::int AS "openingBorrowers",
      count(DISTINCT client_id) FILTER (WHERE snapshot_date=$3::date)::int AS "closingBorrowers"
    FROM observed JOIN branches b ON b.tenant_id=$1 AND b.id=observed.branch_id
    GROUP BY observed.branch_id,b.name,observed.currency`;
  const query = `${scope}, report_rows AS (${projection})`;
  const order = migrations ? 'currency,"fromBucket","toBucket"' : 'branch,branch_id,currency';
  const { rows } = await client.query(`${query} SELECT *,count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY ${order} LIMIT $9 OFFSET $10`, [...selected, limit, (page - 1) * (limit ?? 0)]);
  const total = rows[0]?.__total ?? (page > 1
    ? (await client.query(`${query} SELECT count(*)::int AS total FROM report_rows`, selected)).rows[0]?.total ?? 0 : 0);
  const summary = [{ label: 'Cortes disponibles', value: 2, type: 'integer' as const }];
  if (!migrations) {
    const { rows: [borrowers] } = await client.query<{ opening: number; closing: number }>(`
      ${scope}
      SELECT count(DISTINCT client_id) FILTER (WHERE snapshot_date=$2::date)::int AS opening,
        count(DISTINCT client_id) FILTER (WHERE snapshot_date=$3::date)::int AS closing
      FROM observed`, selected);
    if (borrowers) summary.push(
      { label: 'Prestatarios únicos observados · inicio', value: borrowers.opening, type: 'integer' },
      { label: 'Prestatarios únicos observados · final', value: borrowers.closing, type: 'integer' }
    );
  }
  return { total, rows: rows.map(({ __total: _total, ...row }) => row), summary };
}
