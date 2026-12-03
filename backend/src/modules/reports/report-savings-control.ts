import type { PoolClient } from 'pg';

interface SavingsControlRow {
  branchId: string | null;
  branchName: string | null;
  currency: string;
  subledger: string;
  ledger: string | null;
}

type Cutoff = { tenantId: string; cutoff: string; branchId: string | null; currency: string | null };

/** Company-wide read resolves posting headers even if another branch issued them. */
async function readSavingsControl(client: PoolClient, filter: Cutoff,
  role: 'CUSTOMER_DEPOSITS_LIABILITY' | 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', subledger: string
) {
  return (await client.query<SavingsControlRow>(`
    WITH roles AS (
      SELECT DISTINCT r.account_id, r.currency, r.branch_id
      FROM accounting_account_roles r
      JOIN financial_organizations_177 o ON o.id=r.tenant_id
      WHERE r.tenant_id=$1 AND role_code=$5
        AND r.created_at<(($2::date+1)::timestamp AT TIME ZONE o.timezone)
        AND ($4::text IS NULL OR r.currency=$4)
    ), subledger AS (
      ${subledger}
    ), ledger AS (
      SELECT l.branch_id,l.currency,sum(CASE l.direction WHEN 'CREDIT' THEN l.amount ELSE -l.amount END) AS balance
      FROM accounting_journal_lines l
      JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(l.tenant_id,l.entry_id)
      WHERE l.tenant_id=$1 AND e.entry_kind='POSTING' AND e.operational_date<=$2::date
        AND ($3::uuid IS NULL OR l.branch_id=$3)
        AND EXISTS (SELECT 1 FROM roles r WHERE r.account_id=l.account_id AND r.currency=l.currency)
      GROUP BY l.branch_id,l.currency
    ), scopes AS (
      SELECT branch_id,currency FROM subledger
      UNION SELECT branch_id,currency FROM ledger
    )
    SELECT s.branch_id AS "branchId",b.name AS "branchName",s.currency,
      coalesce(a.balance,0)::numeric(20,2)::text AS subledger,
      CASE WHEN g.balance IS NOT NULL OR EXISTS (
        SELECT 1 FROM roles r WHERE r.currency=s.currency AND (r.branch_id IS NULL OR r.branch_id=s.branch_id)
      ) THEN coalesce(g.balance,0)::numeric(20,2)::text END AS ledger
    FROM scopes s
    LEFT JOIN subledger a ON a.branch_id IS NOT DISTINCT FROM s.branch_id AND a.currency=s.currency
    LEFT JOIN ledger g ON g.branch_id IS NOT DISTINCT FROM s.branch_id AND g.currency=s.currency
    LEFT JOIN branches b ON b.tenant_id=$1 AND b.id=s.branch_id
    ORDER BY b.name,s.branch_id,s.currency`,
    [filter.tenantId, filter.cutoff, filter.branchId, filter.currency, role])).rows;
}

/** Uses the immutable account branch (160) and the dated movements and compensations (162). */
export function readSavingsDepositControl(client: PoolClient, filter: Cutoff) {
  return readSavingsControl(client, filter, 'CUSTOMER_DEPOSITS_LIABILITY', `
      SELECT a.branch_id, m.currency, sum(CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END) AS balance
      FROM customer_account_movements m
      JOIN customer_accounts a ON (a.tenant_id,a.id)=(m.tenant_id,m.account_id)
      WHERE m.tenant_id=$1 AND m.operational_date<=$2::date
        AND ($3::uuid IS NULL OR a.branch_id=$3) AND ($4::text IS NULL OR m.currency=$4)
      GROUP BY a.branch_id,m.currency
  `);
}

/** Reconstructs the visible movements of the 173 interest payable by business date. */
export async function readSavingsInterestControl(client: PoolClient, filter: Cutoff) {
  const externalCash = (await client.query<{ installed: boolean }>(
    "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  const externalBank = externalCash && (await client.query<{installed:boolean}>(
    "SELECT to_regclass('public.interest_bank_facts_227') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  return readSavingsControl(client, filter, 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', `
    SELECT branch_id,currency,sum(amount) AS balance
    FROM (
      SELECT a.branch_id,a.currency,a.amount
      FROM customer_account_interest_accruals a
      JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(a.tenant_id,a.journal_entry_id)
      WHERE a.tenant_id=$1 AND a.status IN ('ACCRUED','CREDITED','REVERSED')
        AND j.entry_kind='POSTING' AND j.operational_date<=$2::date
      UNION ALL
      SELECT p.branch_id,p.currency,-p.amount
      FROM customer_account_interest_postings p
      WHERE p.tenant_id=$1 AND p.status IN ('CREDITED','REVERSED') AND p.operational_date<=$2::date
      UNION ALL
      SELECT r.branch_id,r.currency,r.amount
      FROM customer_account_interest_reversals r
      WHERE r.tenant_id=$1 AND r.status='EXECUTED' AND r.operational_date<=$2::date
      UNION ALL
      SELECT a.branch_id,a.currency,-a.amount
      FROM customer_account_interest_accruals a
      JOIN accounting_events reversal ON reversal.tenant_id=a.tenant_id
        AND reversal.reversal_of_event_id=a.accounting_event_id
        AND reversal.operation_type='ACCOUNT_INTEREST_ACCRUAL'
      JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(reversal.tenant_id,reversal.journal_entry_id)
      WHERE a.tenant_id=$1 AND a.status='REVERSED'
        AND j.entry_kind='POSTING' AND j.operational_date<=$2::date
      ${externalCash ? `UNION ALL
      SELECT p.branch_id,p.currency,CASE WHEN p.kind='PAYMENT' THEN -p.gross ELSE p.gross END
      FROM external_interest_cash_postings_226 p WHERE p.tenant_id=$1 AND p.operational_date<=$2::date` : ''}
      ${externalBank ? `UNION ALL
      SELECT p.branch_id,p.currency,CASE WHEN p.kind='PAYMENT' THEN -p.gross ELSE p.gross END
      FROM interest_bank_facts_227 p WHERE p.tenant_id=$1 AND p.operational_date<=$2::date` : ''}
    ) movements
    WHERE ($3::uuid IS NULL OR branch_id=$3) AND ($4::text IS NULL OR currency=$4)
    GROUP BY branch_id,currency
  `);
}
