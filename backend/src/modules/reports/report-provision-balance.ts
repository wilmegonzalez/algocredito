import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';

/** Posted GL bridge for the retained accounts classified under the allowance role. */
export async function readProvisionBalance(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  if (filter.to > filter.operationalDate) {
    throw { status: 422, code: 'REPORT_RANGE_INVALID', message: 'El corte final no puede ser posterior al día operativo.' };
  }
  const source = `WITH roles AS (
    SELECT DISTINCT r.account_id,r.currency FROM accounting_account_roles r
    JOIN financial_organizations_177 o ON o.id=r.tenant_id
    WHERE r.tenant_id=$1 AND r.role_code='CREDIT_LOSS_ALLOWANCE'
      AND r.created_at<(($3::date+1)::timestamp AT TIME ZONE o.timezone)
  ), coverage AS (
    SELECT a.currency,CASE WHEN a.strategy='OPENING_BALANCE_DATE' THEN a.cutover_date ELSE (
      SELECT min(e.operational_date) FROM accounting_journal_entries e
      WHERE e.tenant_id=a.tenant_id AND e.currency=a.currency AND e.entry_kind='POSTING'
    ) END AS start_at,opening.id AS opening_id FROM accounting_adoptions a
    LEFT JOIN accounting_journal_entries opening ON opening.tenant_id=a.tenant_id AND opening.currency=a.currency
      AND opening.source_type='accounting_adoption' AND opening.source_id=a.id AND opening.id::text=(a.progress->>'entryId')
      AND opening.operation_type='ADOPTION_OPENING' AND opening.status='POSTED' AND opening.entry_kind='POSTING'
      AND opening.operational_date=a.cutover_date AND a.strategy='OPENING_BALANCE_DATE'
    WHERE a.tenant_id=$1 AND a.status='COMPLETED'
  ), postings AS (
    SELECT l.account_id,l.currency,e.operational_date,e.id AS entry_id,
      CASE l.direction WHEN 'CREDIT' THEN l.amount ELSE -l.amount END AS amount,
      EXISTS(SELECT 1 FROM accounting_events x
        WHERE x.tenant_id=e.tenant_id AND x.journal_entry_id=e.id) AS linked
    FROM accounting_journal_lines l
    JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(l.tenant_id,l.entry_id)
    JOIN roles r ON (r.account_id,r.currency)=(l.account_id,l.currency)
    WHERE l.tenant_id=$1 AND e.entry_kind='POSTING' AND e.operational_date<=$3::date
  ), balances AS (
    SELECT r.account_id,r.currency,c.start_at,(c.start_at=$2::date AND c.opening_id IS NOT NULL) AS adopted_opening,
      coalesce(sum(p.amount) FILTER (WHERE p.operational_date<$2::date OR (c.start_at=$2::date AND p.entry_id=c.opening_id)),0) AS opening,
      coalesce(sum(p.amount) FILTER (WHERE p.operational_date>=$2::date AND NOT coalesce(c.start_at=$2::date AND p.entry_id=c.opening_id,false)),0) AS activity,
      coalesce(sum(p.amount) FILTER (WHERE p.operational_date>=$2::date AND NOT p.linked
        AND NOT coalesce(c.start_at=$2::date AND p.entry_id=c.opening_id,false)),0) AS unlinked,
      count(*) FILTER (WHERE p.operational_date>=$2::date AND NOT p.linked
        AND NOT coalesce(c.start_at=$2::date AND p.entry_id=c.opening_id,false))::int AS unlinked_lines,
      coalesce(sum(p.amount),0) AS closing
    FROM roles r LEFT JOIN coverage c ON c.currency=r.currency
    LEFT JOIN postings p ON (p.account_id,p.currency)=(r.account_id,r.currency)
    GROUP BY r.account_id,r.currency,c.start_at,c.opening_id
  )`;
  const args = [tenantId, filter.from, filter.to];
  const result = await client.query(`${source}
    SELECT a.code AS account,a.name,b.currency,b.start_at::text AS "coverageStart",
      CASE WHEN b.start_at<$2::date OR b.adopted_opening THEN b.opening END AS opening,
      b.activity,b.activity-b.unlinked AS "linkedActivity",b.unlinked,b.unlinked_lines AS "unlinkedLines",
      CASE WHEN b.start_at<=$3::date THEN b.closing END AS closing,
      CASE WHEN b.adopted_opening THEN 'Apertura de adopción y cierre con cobertura'
        WHEN b.start_at<$2::date THEN 'Apertura y cierre con cobertura'
        WHEN b.start_at<=$3::date THEN 'Cierre con cobertura, apertura no acreditada'
        ELSE 'Cobertura contable insuficiente' END AS status,count(*) OVER()::int AS "__total"
    FROM balances b JOIN accounting_chart_of_accounts a ON a.tenant_id=$1 AND a.id=b.account_id
    ORDER BY b.currency,a.code,b.account_id LIMIT $4 OFFSET $5`, [...args, limit, (page - 1) * limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM balances`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total, summary: [] };
}
