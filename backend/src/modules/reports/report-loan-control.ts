import type { PoolClient } from 'pg';

type HistoricalLoanControl = {
  tenantId: string; cutoff: string; branchId: string | null; currency: string | null;
};
type HistoricalLoanControlRow = {
  branchName: string; currency: string; observedAt: string; account: string | null;
  subledger: string; ledger: string | null; captured: boolean;
};

export async function readHistoricalLoanControl(client: PoolClient, filter: HistoricalLoanControl) {
  const args = [filter.tenantId, filter.cutoff, filter.branchId, filter.currency];
  const { rows: [contract] } = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_portfolio_capture_principal_gl') IS NOT NULL AS available");
  if (contract?.available) {
    const frozen = await client.query<HistoricalLoanControlRow>(`
      SELECT b.name AS "branchName",s.currency,a.code AS account,s.principal::text AS subledger,s.ledger::text AS ledger,
        to_char(s.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||' UTC' AS "observedAt",true AS captured
      FROM report_portfolio_capture_principal_gl s
      JOIN branches b ON (b.tenant_id,b.id)=(s.tenant_id,s.branch_id)
      LEFT JOIN accounting_chart_of_accounts a ON (a.tenant_id,a.id)=(s.tenant_id,s.account_id)
      WHERE s.tenant_id=$1 AND s.observed_on=$2::date
        AND ($3::uuid IS NULL OR s.branch_id=$3) AND ($4::text IS NULL OR s.currency=$4)
      ORDER BY b.name,s.branch_id,s.currency`, args);
    if (frozen.rows.length) return frozen.rows;
  }
  const result = await client.query<HistoricalLoanControlRow>(`
    WITH observed AS (
      SELECT s.branch_id,s.currency,c.observed_at,sum(s.principal) AS principal
      FROM report_portfolio_captures c
      JOIN report_portfolio_capture_loans s ON (s.tenant_id,s.observed_on)=(c.tenant_id,c.observed_on)
      WHERE c.tenant_id=$1 AND c.observed_on=$2::date
        AND ($3::uuid IS NULL OR s.branch_id=$3) AND ($4::text IS NULL OR s.currency=$4)
      GROUP BY s.branch_id,s.currency,c.observed_at
    )
    SELECT b.name AS "branchName",o.currency,chart.code AS account,
      to_char(o.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')||' UTC' AS "observedAt",
      o.principal::text AS subledger,
      CASE WHEN role.account_id IS NOT NULL THEN coalesce(ledger.balance,0)::text END AS ledger,false AS captured
    FROM observed o
    JOIN branches b ON b.tenant_id=$1 AND b.id=o.branch_id
    LEFT JOIN LATERAL (
      SELECT r.account_id FROM accounting_account_roles r
      WHERE r.tenant_id=$1 AND r.currency=o.currency AND r.role_code='LOAN_PRINCIPAL_RECEIVABLE'
        AND (r.branch_id=o.branch_id OR r.branch_id IS NULL)
        AND r.created_at<=o.observed_at AND (r.disabled_at IS NULL OR r.disabled_at>o.observed_at)
      ORDER BY (r.branch_id IS NOT NULL) DESC,r.created_at DESC,r.id LIMIT 1
    ) role ON true
    LEFT JOIN accounting_chart_of_accounts chart ON chart.tenant_id=$1 AND chart.id=role.account_id
    LEFT JOIN LATERAL (
      SELECT sum(l.debit-l.credit) AS balance
      FROM accounting_journal_lines l
      JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(l.tenant_id,l.entry_id)
      WHERE l.tenant_id=$1 AND l.branch_id=o.branch_id AND l.currency=o.currency AND l.account_id=role.account_id
        AND e.entry_kind='POSTING' AND e.operational_date<=$2::date AND e.posted_at<=o.observed_at
    ) ledger ON true
    ORDER BY b.name,o.branch_id,o.currency
  `, args);
  return result.rows;
}
