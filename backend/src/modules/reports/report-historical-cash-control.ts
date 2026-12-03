import type { PoolClient } from 'pg';

interface CashCutoffRow {
  branchName: string;
  currency: string;
  custody: 'VAULT' | 'CASHIER' | 'OFFICER';
  subledger: string;
  ledger: string | null;
}

/** Historical control by custody at the end of the institution's business date. */
export async function readHistoricalCashControl(client: PoolClient, filter: {
  tenantId: string; cutoff: string; branchId: string | null; currency: string | null;
}) {
  return (await client.query<CashCutoffRow>(`
    WITH boundary AS (
      SELECT ($2::date+1)::timestamp AT TIME ZONE timezone AS end_at
      FROM financial_organizations_177 WHERE id=$1
    ), control_roles(custody, role_code) AS (
      VALUES ('VAULT','VAULT_CASH_CONTROL'),('CASHIER','CASHIER_CASH_CONTROL'),('OFFICER','OFFICER_CASH_CONTROL')
    ), roles AS (
      SELECT DISTINCT k.custody,r.account_id,r.branch_id,r.currency
      FROM accounting_account_roles r JOIN control_roles k ON k.role_code=r.role_code
      CROSS JOIN boundary x
      WHERE r.tenant_id=$1 AND r.created_at<x.end_at AND ($4::text IS NULL OR r.currency=$4)
    ), movements AS (
      SELECT 'VAULT' AS custody,v.branch_id,v.currency,CASE v.direction WHEN 'INFLOW' THEN v.amount ELSE -v.amount END AS amount
      FROM cash_vault_movements v CROSS JOIN boundary x
      WHERE v.tenant_id=$1 AND v.operational_date<=$2::date
        AND (v.status='POSTED' OR v.reversed_at>=x.end_at)
        AND ($3::uuid IS NULL OR v.branch_id=$3) AND ($4::text IS NULL OR v.currency=$4)
      UNION ALL
      SELECT 'CASHIER',m.branch_id,m.currency,(CASE m.direction WHEN 'IN' THEN m.quantity ELSE -m.quantity END)*d.face_value
      FROM cash_denomination_movements m JOIN currency_denominations d ON d.id=m.denomination_id
      WHERE m.tenant_id=$1 AND m.operational_date<=$2::date
        AND ($3::uuid IS NULL OR m.branch_id=$3) AND ($4::text IS NULL OR m.currency=$4)
      UNION ALL
      SELECT 'OFFICER',m.branch_id,m.currency,(CASE m.direction WHEN 'IN' THEN m.quantity ELSE -m.quantity END)*d.face_value
      FROM cash_officer_denomination_movements m JOIN currency_denominations d ON d.id=m.denomination_id
      WHERE m.tenant_id=$1 AND m.operational_date<=$2::date
        AND ($3::uuid IS NULL OR m.branch_id=$3) AND ($4::text IS NULL OR m.currency=$4)
    ), subledger AS (
      SELECT custody,branch_id,currency,sum(amount) AS balance FROM movements GROUP BY custody,branch_id,currency
    ), ledger AS (
      SELECT k.custody,l.branch_id,l.currency,sum(CASE l.direction WHEN 'DEBIT' THEN l.amount ELSE -l.amount END) AS balance
      FROM accounting_journal_lines l
      JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(l.tenant_id,l.entry_id)
      CROSS JOIN control_roles k
      WHERE l.tenant_id=$1 AND j.entry_kind='POSTING' AND j.operational_date<=$2::date
        AND ($3::uuid IS NULL OR l.branch_id=$3)
        AND EXISTS (SELECT 1 FROM roles r WHERE r.custody=k.custody AND r.account_id=l.account_id
          AND r.currency=l.currency AND (r.branch_id IS NULL OR r.branch_id=l.branch_id))
      GROUP BY k.custody,l.branch_id,l.currency
    ), scopes AS (
      SELECT custody,branch_id,currency FROM subledger
      UNION SELECT custody,branch_id,currency FROM ledger
    )
    SELECT coalesce(b.name,'Sin sucursal acreditada') AS "branchName",s.currency,s.custody,
      coalesce(a.balance,0)::numeric(20,2)::text AS subledger,
      CASE WHEN EXISTS (SELECT 1 FROM roles r
        WHERE r.custody=s.custody AND r.currency=s.currency AND (r.branch_id IS NULL OR r.branch_id=s.branch_id))
        THEN coalesce(g.balance,0)::numeric(20,2)::text END AS ledger
    FROM scopes s
    LEFT JOIN subledger a ON a.custody=s.custody AND a.branch_id IS NOT DISTINCT FROM s.branch_id AND a.currency=s.currency
    LEFT JOIN ledger g ON g.custody=s.custody AND g.branch_id IS NOT DISTINCT FROM s.branch_id AND g.currency=s.currency
    LEFT JOIN branches b ON b.tenant_id=$1 AND b.id=s.branch_id
    ORDER BY b.name,s.branch_id,s.currency,s.custody`,
    [filter.tenantId, filter.cutoff, filter.branchId, filter.currency])).rows;
}
