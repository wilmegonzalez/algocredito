import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

function request(handler: RequestHandler, input: Request): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const response = {
      set() { return response; },
      status(value: number) { status = value; return response; },
      json(body: unknown) { resolve({ status, body }); }
    } as unknown as Response;
    void Promise.resolve(handler(input, response, reject));
  });
}

test('R2.2-A: versionado, revisión independiente y vigencia de la metodología', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1' || process.env.REPORT_METHODOLOGY_TEST !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { proposeProfitabilityMethodology, decideProfitabilityMethodology, listProfitabilityMethodologies,
    approvedProfitabilityMethodologies } = await import('../src/modules/reports/report-methodology.service.js');
  const seed = await pool.connect();
  let first: CashFixture, second: CashFixture;
  try {
    first = await seedCashTenant(seed, { label: 'Metodologías A' });
    second = await seedCashTenant(seed, { label: 'Metodologías B' });
  } finally { seed.release(); }
  // The test requires a disposable database and leaves immutable approved
  // records behind. Let the harness drop the database without elevating runtime ACLs.
  t.after(() => pool.end());

  const testQuery = <T>(fx: CashFixture, task: (client: PoolClient) => Promise<T>) =>
    withBranch(fx, () => withTenant(fx.tenantId, task));
  const { rows, effectiveOn } = await testQuery(first, async client => {
    await client.query(`UPDATE roles r SET permissions=permissions||ARRAY['accounting.period.manage','branches.view-all']
      FROM memberships m WHERE m.role_id=r.id AND m.tenant_id=$1 AND m.user_id=$2`, [first.tenantId, first.officerId]);
    const chart = await client.query(`SELECT id,account_type FROM accounting_chart_of_accounts
      WHERE tenant_id=$1 AND is_active AND allows_posting AND account_type IN ('INCOME','EXPENSE') ORDER BY code`, [first.tenantId]);
    const dates = await client.query(`SELECT (((now() AT TIME ZONE timezone)::date)+2)::text AS date FROM organizations WHERE id=$1`, [first.tenantId]);
    return { rows: chart.rows, effectiveOn: dates.rows[0].date as string };
  });
  const classifications: Record<string, string> = Object.fromEntries(rows.map(row => [row.id, 'EXCLUDED']));
  const income = rows.filter(row => row.account_type === 'INCOME');
  const expense = rows.filter(row => row.account_type === 'EXPENSE');
  classifications[income[0].id] = 'INTEREST_INCOME';
  classifications[expense[0].id] = 'INTEREST_EXPENSE';
  classifications[expense[1].id] = 'OPERATING_EXPENSE';
  const invoke = (fx: CashFixture, actor: string, handler: RequestHandler, body?: unknown, methodologyId?: string) => {
    const base = fakeRequest(fx, actor, { role: actor === fx.ownerId ? 'OWNER' : 'CUSTOM',
      permissions: actor === fx.ownerId ? ['*'] : ['accounting.period.manage','branches.view-all'], body,
      params: methodologyId ? { methodologyId } : {} }) as Request;
    return withBranch(fx, () => request(handler, { ...base, query: {} } as Request));
  };
  const data = { effectiveOn, classifications, basis: 'Clasificación íntegra de prueba institucional' };
  const draft = await invoke(first, first.ownerId, proposeProfitabilityMethodology, data);
  assert.equal(draft.status, 201);
  assert.equal(draft.body.version, 1);
  assert.equal(draft.body.status, 'PROPOSED');
  assert.deepEqual(await testQuery(first, c => approvedProfitabilityMethodologies(c, first.tenantId, effectiveOn, effectiveOn)), []);
  const decision = { status: 'APPROVED', reason: 'Revisión independiente sintética completa' };
  await assert.rejects(invoke(first, first.ownerId, decideProfitabilityMethodology, decision, draft.body.id), { status: 403 });
  await assert.rejects(invoke(second, second.ownerId, decideProfitabilityMethodology, decision, draft.body.id), { status: 404 });
  const result = await Promise.allSettled([
    invoke(first, first.officerId, decideProfitabilityMethodology, decision, draft.body.id),
    invoke(first, first.officerId, decideProfitabilityMethodology, decision, draft.body.id)
  ]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(result.filter(item => item.status === 'rejected' && item.reason.status === 409).length, 1);
  const previousDate = new Date(Date.parse(effectiveOn) - 86_400_000).toISOString().slice(0, 10);
  assert.deepEqual(await testQuery(first, c => approvedProfitabilityMethodologies(c, first.tenantId, previousDate, previousDate)), []);
  assert.equal((await testQuery(first, c => approvedProfitabilityMethodologies(c, first.tenantId, effectiveOn, effectiveOn)))[0]?.version, 1);
  assert.equal((await invoke(second, second.ownerId, listProfitabilityMethodologies)).body.items.length, 0);
  await assert.rejects(testQuery(first, c => c.query("UPDATE report_profitability_methodologies SET basis='Intento directo de modificación' WHERE id=$1",
    [draft.body.id])), /REPORT_METHODOLOGY_IMMUTABLE/);
  const audited = await testQuery(first, c => c.query(`SELECT action FROM audit_logs
    WHERE tenant_id=$1 AND action IN ('REPORT_METHODOLOGY_PROPOSED','REPORT_METHODOLOGY_DECIDED') ORDER BY action`, [first.tenantId]));
  assert.deepEqual(audited.rows.map(row => row.action), ['REPORT_METHODOLOGY_DECIDED','REPORT_METHODOLOGY_PROPOSED']);
});
