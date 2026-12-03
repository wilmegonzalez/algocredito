import type { PoolClient } from 'pg';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import {
  annotateWorkerContext, isShutdownNoise, startWorkerLoop, workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { currentPortfolioCte } from '../portfolio-aging/portfolio-aging.repository.js';
import { reportsRepository } from './reports.repository.js';
import type { DetailedReportFilters } from './reports.schemas.js';

async function captureSchemaAvailable(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_portfolio_captures') IS NOT NULL AS available"
  );
  return rows[0]?.available === true;
}

export async function recordPortfolioObservation(client: PoolClient, tenantId: string): Promise<boolean> {
  // Serialize captures per tenant across replicas, including an interrupted delivery.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('report-portfolio-capture:'||$1,0))", [tenantId]);
  const result = await client.query<{ id: string; date: string }>(`
    INSERT INTO report_portfolio_captures (tenant_id, methodology_version)
    SELECT id, 1 FROM organizations WHERE id=$1 AND is_active
    ON CONFLICT (tenant_id, observed_on) DO NOTHING
    RETURNING id, observed_on::text AS date
  `, [tenantId]);
  const capture = result.rows[0];
  if (!capture) return false;
  const control = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_portfolio_capture_principal_gl') IS NOT NULL AS available");
  const capturePrincipal = control.rows[0]?.available ? `, principal_by_scope AS (
      SELECT servicing_branch_id AS branch_id,currency,sum(principal_balance) AS principal
      FROM portfolio GROUP BY servicing_branch_id,currency
    ), principal_scopes AS (
      SELECT branch_id,currency FROM principal_by_scope
      UNION
      SELECT l.branch_id,l.currency FROM accounting_journal_lines l
      JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(l.tenant_id,l.entry_id)
      WHERE l.tenant_id=$1 AND l.branch_id IS NOT NULL AND e.entry_kind='POSTING' AND e.operational_date<=$2::date
        AND EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.currency=l.currency
          AND r.account_id=l.account_id AND r.role_code='LOAN_PRINCIPAL_RECEIVABLE' AND r.status='ACTIVE'
          AND (r.branch_id=l.branch_id OR r.branch_id IS NULL))
    ), inserted_principal_gl AS (
      INSERT INTO report_portfolio_capture_principal_gl
        (tenant_id,observed_on,branch_id,currency,account_id,principal,ledger)
      SELECT $1,$2::date,s.branch_id,s.currency,r.account_id,coalesce(p.principal,0),
        CASE WHEN r.account_id IS NOT NULL THEN coalesce(gl.balance,0) END
      FROM principal_scopes s LEFT JOIN principal_by_scope p USING (branch_id,currency)
      LEFT JOIN LATERAL (
        SELECT role.account_id FROM accounting_account_roles role
        WHERE role.tenant_id=$1 AND role.currency=s.currency AND role.role_code='LOAN_PRINCIPAL_RECEIVABLE'
          AND role.status='ACTIVE' AND (role.branch_id=s.branch_id OR role.branch_id IS NULL)
        ORDER BY (role.branch_id IS NOT NULL) DESC,role.created_at DESC,role.id LIMIT 1
      ) r ON true
      LEFT JOIN LATERAL (
        SELECT sum(l.debit-l.credit) AS balance FROM accounting_journal_lines l
        JOIN accounting_journal_entries e ON (e.tenant_id,e.id)=(l.tenant_id,l.entry_id)
        WHERE l.tenant_id=$1 AND l.account_id=r.account_id AND l.currency=s.currency AND l.branch_id=s.branch_id
          AND e.entry_kind='POSTING' AND e.operational_date<=$2::date
      ) gl ON true
    )` : '';

  // Both projections must see the same MVCC snapshot. The header and both
  // projections are published together with the audit record on commit.
  const details = await client.query<{ date: string }>(`
    WITH portfolio AS (
      ${currentPortfolioCte}
      SELECT p.* FROM calculated p WHERE p.principal_balance>0 AND NOT EXISTS (
        SELECT 1 FROM loan_charge_offs c WHERE c.tenant_id=$1 AND c.loan_id=p.id AND c.status='APPLIED'
      )
    ), inserted_loans AS (
      INSERT INTO report_portfolio_capture_loans
        (tenant_id, observed_on, loan_id, branch_id, product_id, assigned_to, currency,
         principal, oldest_principal_due, delinquency_days)
      SELECT $1, $2::date, id, servicing_branch_id, product_id, assigned_to, currency,
        principal_balance, oldest_principal_due_date, days_overdue
      FROM portfolio
    ), posted AS (
      SELECT c.loan_id, c.branch_id, l.product_id, l.assigned_to, j.currency, c.component,
        CASE WHEN (c.direction='CREDIT') = (e.reversal_of_event_id IS NULL)
          THEN c.amount ELSE -c.amount END AS credit_net
      FROM accounting_events e
      JOIN accounting_journal_entries j ON j.tenant_id=e.tenant_id AND j.id=e.journal_entry_id
      JOIN accounting_event_components c
        ON c.tenant_id=e.tenant_id AND c.event_id=coalesce(e.reversal_of_event_id,e.id)
      JOIN loans l ON l.tenant_id=c.tenant_id AND l.id=c.loan_id
      WHERE e.tenant_id=$1 AND j.entry_kind='POSTING' AND j.operational_date<=$2::date
        AND c.component IN ('PROVISION_ALLOWANCE','CHARGE_OFF_ALLOWANCE','CHARGE_OFF_PRINCIPAL','RECOVERY')
    ), inserted_ledger AS (
      INSERT INTO report_portfolio_capture_ledger
        (tenant_id, observed_on, loan_id, branch_id, product_id, assigned_to, currency,
         provision_movements, allowance_consumed, principal_charged_off, recoveries)
      SELECT $1,$2::date,loan_id,branch_id,product_id,assigned_to,currency,
        coalesce(sum(credit_net) FILTER (WHERE component='PROVISION_ALLOWANCE'),0),
        coalesce(-sum(credit_net) FILTER (WHERE component='CHARGE_OFF_ALLOWANCE'),0),
        coalesce(sum(credit_net) FILTER (WHERE component='CHARGE_OFF_PRINCIPAL'),0),
        coalesce(sum(credit_net) FILTER (WHERE component='RECOVERY'),0)
      FROM posted GROUP BY loan_id,branch_id,product_id,assigned_to,currency
    )${capturePrincipal}
    SELECT (statement_timestamp() AT TIME ZONE timezone)::date::text AS date
    FROM organizations WHERE id=$1 AND is_active
  `, [tenantId, capture.date, false, null]);
  const observed = details.rows[0];
  if (!observed || observed.date !== capture.date) {
    throw new Error('La empresa o la fecha local cambió durante la captura de cartera.');
  }
  await client.query(`INSERT INTO audit_logs (tenant_id, action, entity_type, entity_id, metadata)
    VALUES ($1,'report.portfolio.observed','report_portfolio_capture',$2,$3)`,
  [tenantId, capture.id, { observedOn: capture.date, methodologyVersion: 1 }]);
  return true;
}

export function startReportPortfolioCapture(): () => Promise<void> {
  const loop = startWorkerLoop({
    name: 'report-portfolio-capture', intervalMs: 60 * 60_000,
    async run() {
      const available = await reportsRepository.query<{ available: boolean }>(
        "SELECT to_regclass('public.report_portfolio_captures') IS NOT NULL AS available"
      );
      if (!available.rows[0]?.available) return;
      const tenants = await reportsRepository.query<{ id: string }>(
        'SELECT id FROM organizations WHERE is_active ORDER BY id'
      );
      for (const tenant of tenants.rows) {
        if (workersAreStopping()) break;
        annotateWorkerContext({ tenantId: tenant.id });
        try {
          await reportsRepository.withTenant(tenant.id, client => recordPortfolioObservation(client, tenant.id));
        } catch (error) {
          if (isShutdownNoise(error)) break;
          if (isDatabaseUnavailable(error)) throw error;
          console.error(JSON.stringify({ event: 'report.portfolio.capture_failed', tenantId: tenant.id }));
        }
      }
    }
  });
  return () => loop.stop();
}

export async function readPortfolioObservationSeries(
  client: PoolClient, tenantId: string, filters: DetailedReportFilters, page: number, limit: number, ledger = false
) {
  if (!await captureSchemaAvailable(client)) {
    return { total: 0, rows: [], summary: [{ label: 'Fuente histórica', value: 'Requiere el esquema 216', type: 'text' as const }] };
  }
  const grain = filters.status === 'QUARTERLY' ? 'quarter' : filters.status === 'ANNUAL' ? 'year' : 'month';
  const args = [tenantId, filters.from, filters.to, filters.branchId || null, filters.productId || null,
    filters.userId || null, filters.assignedOnly, filters.currentUserId, grain];

  const cuts = `WITH cuts AS (
    SELECT DISTINCT ON (date_trunc($9, observed_on::timestamp)) observed_on,
      date_trunc($9, observed_on::timestamp)::date AS period,
      to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||' UTC' AS observed_at,
      methodology_version
    FROM report_portfolio_captures
    WHERE tenant_id=$1 AND observed_on BETWEEN $2::date AND $3::date
    ORDER BY date_trunc($9, observed_on::timestamp), observed_on DESC
  )`;
  const aggregations = ledger ? `
      sum(s.provision_movements) AS "provisionMovements",
      sum(s.allowance_consumed) AS "allowanceConsumed",
      sum(s.principal_charged_off) AS "principalChargedOff",
      sum(s.recoveries) AS recoveries` : `
      count(*)::int AS loans, sum(s.principal) AS "exposedCapital",
      coalesce(sum(s.principal) FILTER (WHERE s.delinquency_days>0),0) AS "delinquentCapital",
      coalesce(sum(s.principal) FILTER (WHERE s.observed_on-s.oldest_principal_due>30),0) AS "capital30",
      coalesce(sum(s.principal) FILTER (WHERE s.observed_on-s.oldest_principal_due>60),0) AS "capital60",
      coalesce(sum(s.principal) FILTER (WHERE s.observed_on-s.oldest_principal_due>90),0) AS "capital90"`;
  const source = `${cuts}, report_rows AS (
    SELECT k.period::text AS period, k.observed_on::text AS "observedOn",
      k.observed_at AS "observedAt", k.methodology_version AS "methodologyVersion", s.currency,
      ${aggregations}
    FROM cuts k
    JOIN ${ledger ? 'report_portfolio_capture_ledger' : 'report_portfolio_capture_loans'} s
      ON s.tenant_id=$1 AND s.observed_on=k.observed_on
    JOIN loans l ON l.tenant_id=s.tenant_id AND l.id=s.loan_id
    WHERE ($4::uuid IS NULL OR (s.branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR s.product_id=$5)
      AND ($6::uuid IS NULL OR s.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
    GROUP BY k.period,k.observed_on,k.observed_at,k.methodology_version,s.currency
  )`;
  const rates = ledger ? '' : `
      round("capital30"*100/"exposedCapital",2) AS "par30",
      round("capital60"*100/"exposedCapital",2) AS "par60",
      round("capital90"*100/"exposedCapital",2) AS "par90",`;
  const { rows } = await client.query(`${source}
    SELECT *, ${rates} count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY period DESC,currency LIMIT $10 OFFSET $11
  `, [...args, limit, (page - 1) * limit]);
  const total = rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  return { total, rows: rows.map(({ __total: _total, ...row }) => row), summary: [] };
}
