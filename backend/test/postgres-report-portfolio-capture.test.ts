import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { seedAccountsUiLoan } from './fixtures/accounts-e2e-seed.js';
import { fakeRequest, seedCashTenant, withBranch } from './helpers/cash-fixture.js';

test('PG 216: portfolio observation is atomic, sealed, scoped and captured once', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1' || process.env.REPORT_PORTFOLIO_CAPTURE_TEST !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { recordPortfolioObservation, readPortfolioObservationSeries } =
    await import('../src/modules/reports/report-portfolio-capture.js');
  const seed = await pool.connect();
  let first, second;
  try {
    first = await seedCashTenant(seed, { label: 'PortfolioA' });
    second = await seedCashTenant(seed, { label: 'PortfolioB' });
  } finally {
    seed.release();
  }
  t.after(() => pool.end());

  const clientId = randomUUID();
  const today = await withTenant(first.tenantId, async client => {
    await client.query(`INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,status,
      approval_status,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,servicing_branch_id)
      VALUES ($1,$2,'Cliente','Sintético','8095550108',$3,'ACTIVE','APPROVED',$3,now(),$4,'{}',$5)`,
    [clientId, first.tenantId, first.ownerId, first.policyVersionId, first.branchId]);
    const { rows } = await client.query<{ date: string }>(`SELECT (now() AT TIME ZONE timezone)::date::text AS date
      FROM organizations WHERE id=$1`, [first.tenantId]);
    return rows[0]!.date;
  });
  const { loanId } = await seedAccountsUiLoan(first.tenantId, first.ownerId, clientId);
  await withTenant(first.tenantId, client => client.query(`UPDATE installments SET due_date=$3::date-75
    WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [first.tenantId, loanId, today]));
  const { putCreditLossPolicy, runLoanAccountingBatch } = await import('../src/modules/accounting/loan-accounting.service.js');
  await withBranch(first, () => putCreditLossPolicy(fakeRequest(first, first.ownerId, {
    role: 'OWNER', permissions: ['*'], body: { exposureBase: 'PRINCIPAL', changeReason: 'Política sintética de provisión',
      buckets: [{ minDaysPastDue: 0, ratePercent: 0 }, { minDaysPastDue: 60, ratePercent: 25 }] }
  })));
  const provision = await runLoanAccountingBatch({
    tenantId: first.tenantId, actorId: first.ownerId, kind: 'PROVISION', runId: randomUUID()
  });
  assert.deepEqual(provision.failures, []);
  assert.equal(provision.adjusted, 1);
  await assert.rejects(withTenant(first.tenantId, async client => {
    assert.equal(await recordPortfolioObservation(client, first.tenantId), true);
    throw new Error('simulated rollback');
  }), /simulated rollback/);
  const attempts = await Promise.all([
    withTenant(first.tenantId, client => recordPortfolioObservation(client, first.tenantId)),
    withTenant(first.tenantId, client => recordPortfolioObservation(client, first.tenantId))
  ]);
  assert.deepEqual(attempts.sort(), [false, true]);
  const filters = { from: today, to: today, operationalDate: today, branchId: '', productId: '', userId: '',
    clientId: '', search: '', status: 'QUARTERLY', assignedOnly: false, currentUserId: first.ownerId };
  const source = async () => withTenant(first.tenantId, client =>
    readPortfolioObservationSeries(client, first.tenantId, filters, 1, 10));
  const captured = await source();
  const annual = await withTenant(first.tenantId, client =>
    readPortfolioObservationSeries(client, first.tenantId, { ...filters, status: 'ANNUAL' }, 1, 10));
  assert.equal(annual.rows[0]?.period, today.slice(0, 4) + '-01-01');
  const before = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  assert.equal((await withTenant(first.tenantId, client =>
    readPortfolioObservationSeries(client, first.tenantId, { ...filters, from: before, to: before }, 1, 10))).total, 0);
  assert.equal(captured.total, 1);
  assert.equal(captured.rows[0]?.observedOn, today);
  assert.equal(captured.rows[0]?.currency, 'DOP');
  assert.equal(Number(captured.rows[0]?.exposedCapital), 1000);
  assert.equal(Number(captured.rows[0]?.capital30), 1000);
  assert.equal(Number(captured.rows[0]?.par30), 100);
  assert.equal(Number(captured.rows[0]?.par60), 100);
  assert.equal(Number(captured.rows[0]?.par90), 0);
  const posted = await withTenant(first.tenantId, client =>
    readPortfolioObservationSeries(client, first.tenantId, filters, 1, 10, true));
  assert.equal(posted.total, 1);
  assert.equal(Number(posted.rows[0]?.provisionMovements), 250);
  assert.equal(Number(posted.rows[0]?.principalChargedOff), 0);
  assert.equal(Number(posted.rows[0]?.recoveries), 0);
  assert.equal(captured.rows[0]?.methodologyVersion, 1);
  assert.equal((await withTenant(second.tenantId, client =>
    readPortfolioObservationSeries(client, second.tenantId, filters, 1, 10))).total, 0);
  assert.equal((await withTenant(first.tenantId, client =>
    readPortfolioObservationSeries(client, first.tenantId, { ...filters, assignedOnly: true }, 1, 10))).total, 0);
  const otherBranch = await withTenant(first.tenantId, async client => (await client.query(`
    INSERT INTO branches (tenant_id, code, name, status, is_main, timezone, created_by, currency)
    VALUES ($1,'OTRA','Otra','ACTIVE',false,'America/Santo_Domingo',$2,'DOP') RETURNING id`,
  [first.tenantId, first.ownerId])).rows[0].id as string);
  const branchResult = await runWithBranchContext({
    ...first.branchContext, mode: 'BRANCH', branchId: otherBranch, allowedBranchIds: [otherBranch], canViewAll: false
  }, source);
  assert.equal(branchResult.total, 0);
  await assert.rejects(withTenant(first.tenantId, client => client.query(
    'UPDATE report_portfolio_capture_loans SET principal=1 WHERE tenant_id=$1 AND loan_id=$2',
    [first.tenantId, loanId])), /REPORT_PORTFOLIO_CAPTURE_IMMUTABLE|permission denied/);
  await assert.rejects(withTenant(first.tenantId, client => client.query(`
    INSERT INTO report_portfolio_capture_loans
      (tenant_id, observed_on, loan_id, branch_id, currency, principal, delinquency_days)
    VALUES ($1,$2,$3,$4,'DOP',1,0)`, [first.tenantId, today, randomUUID(), first.branchId])),
  /REPORT_PORTFOLIO_CAPTURE_SEALED/);
  const audits = await withTenant(first.tenantId, client => client.query(
    "SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='report.portfolio.observed'", [first.tenantId]));
  assert.equal(audits.rows[0].n, 1);
});
