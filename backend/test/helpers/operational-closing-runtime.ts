import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import { pool, withTenant } from '../../src/core/database/database.js';
import { runWithBranchContext } from '../../src/core/database/branch-request-context.js';
import { errorHandler } from '../../src/core/http/error.middleware.js';
import { branchContextFor } from '../../src/modules/branches/branch-access.service.js';
import { reconciliationRouter } from '../../src/modules/reconciliation/reconciliation.routes.js';
import { paymentsRouter } from '../../src/modules/payments/payments.routes.js';
import { currentTenantPolicy } from '../../src/core/policies/tenant-policy.service.js';
import type { SessionUser } from '../../src/shared/types.js';
import { seedCashTenant } from './cash-fixture.js';
import { useCashRecognition } from './accounting-policy.js';

// Invocado por el runner existente de roles/barrera, nunca contra una base persistente.
// Solo la preparación usa el administrador; HTTP, lecturas y escritura usan runtime.
test('OCL04: corte empresarial HTTP con runtime separado y RLS real', async t => {
  assert.equal(process.env.CLOSING_TEST_DISPOSABLE, '1');
  const target = new URL(process.env.DATABASE_URL!);
  assert.equal(target.hostname, '127.0.0.1'); assert.equal(target.pathname, '/algocredito_test');
  const setupPool = new pg.Pool({ connectionString: process.env.CLOSING_TEST_ADMIN_URL });
  const admin = await setupPool.connect();
  t.after(async () => { await pool.end(); admin.release(); await setupPool.end(); });
  const f = await seedCashTenant(admin, { label: 'OCL04 runtime A' });
  await currentTenantPolicy(admin, f.tenantId); await useCashRecognition(admin, f.tenantId, f.ownerId);
  await admin.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1', [f.tenantId]);
  const ids = [f.branchId, randomUUID(), randomUUID()];
  for (let n = 1; n < ids.length; n++) await admin.query(
    "INSERT INTO branches(id,tenant_id,name,code,timezone) VALUES($1,$2,$3,$4,'America/Santo_Domingo')",
    [ids[n], f.tenantId, `Runtime sucursal ${n}`, `RT${n}`]);
  const foreign = await seedCashTenant(admin, { label: 'OCL04 runtime tenant B' });
  await currentTenantPolicy(admin, foreign.tenantId); await useCashRecognition(admin, foreign.tenantId, foreign.ownerId);
  await admin.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1', [foreign.tenantId]);
  const loans: string[] = [];
  for (const [tenant, actor, policy, branch, amount] of [
    [f.tenantId, f.ownerId, f.policyVersionId, ids[0], 100],
    [f.tenantId, f.ownerId, f.policyVersionId, ids[1], 200],
    [f.tenantId, f.ownerId, f.policyVersionId, ids[2], 300],
    [foreign.tenantId, foreign.ownerId, foreign.policyVersionId, foreign.branchId, 900]
  ] as const) {
    await admin.query("SELECT set_config('app.tenant_id',$1,false)", [tenant]);
    const clientId = randomUUID(), loanId = randomUUID(); loans.push(loanId);
    await admin.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'OCL04','Aislado','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [clientId, tenant, actor, policy, branch]);
    await admin.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,annual_interest_rate,installment_count,
      frequency,disbursement_date,first_payment_date,planned_first_payment_date,total_interest,total_payable,status,
      created_by,currency,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,$4,$5::numeric*2,0,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+35,CURRENT_DATE+35,0,$5::numeric*2,
      'ACTIVE',$6,'DOP',$7,'{}',$8,$8)`, [loanId, tenant, clientId, `OCLRT-${loanId.slice(0, 20)}`, amount, actor, policy, branch]);
    await admin.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,
      interest_amount,total_amount,paid_amount,balance_after,status) VALUES
      ($1,$2,1,CURRENT_DATE+35,$3::numeric,0,$3::numeric,0,$3::numeric,'PENDING'),
      ($1,$2,2,CURRENT_DATE+70,$3::numeric,0,$3::numeric,0,0,'PENDING')`, [tenant, loanId, amount]);
  }
  let active = f, permissions = ['*'], role: SessionUser['role'] = 'OWNER';
  const app = express(); app.use(express.json());
  app.use(async (req, _res, next) => {
    try {
      const auth = { tenantId: active.tenantId, userId: active.ownerId, role, permissions } as SessionUser;
      const context = await branchContextFor(auth, req.get('X-Branch-Id'));
      Object.assign(req, { auth, branchContext: context });
      runWithBranchContext(context, () => next());
    } catch (error) { next(error); }
  });
  app.use('/api', paymentsRouter, reconciliationRouter); app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1'); await new Promise<void>(r => server.once('listening', r));
  t.after(() => new Promise<void>(r => server.close(() => r())));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const http = async (path: string, branch = ids[0], body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, { method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'X-Branch-Id': branch }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const q = (sql: string, values: unknown[] = []) => runWithBranchContext(f.branchContext,
    () => withTenant(f.tenantId, c => c.query(sql, values)));

  await t.test('runtime auténtico: no owner/superusuario/BYPASSRLS; FORCE RLS y tenant preservados', async () => {
    const r = (await q(`SELECT current_user,session_user,r.rolsuper,r.rolbypassrls,
      (SELECT bool_or(pg_has_role(current_user,c.relowner,'MEMBER')) FROM pg_class c
       WHERE c.relname IN ('payments','operational_day_closures')) owns,
      (SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity) FROM pg_class c
       WHERE c.relname IN ('payments','operational_day_closures')) rls FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
    assert.equal(r.current_user, 'closing_runtime'); assert.equal(r.session_user, 'closing_runtime');
    assert.equal(r.rolsuper, false); assert.equal(r.rolbypassrls, false); assert.equal(r.owns, false); assert.equal(r.rls, true);
  });
  await t.test('HTTP real: pagos A100/B200/C300 y tenant B900; consulta de cualquier sucursal = 600', async () => {
    for (let n = 0; n < 4; n++) {
      if (n === 3) active = foreign;
      const result = await http('/payments', n === 3 ? foreign.branchId : ids[n], {
        loanId: loans[n], amount: [100, 200, 300, 900][n], method: 'TRANSFER', paymentType: 'INSTALLMENT',
        collectorIsRecorder: true, reference: 'OCL04 aislado', idempotencyKey: randomUUID() });
      assert.equal(result.status, 201, JSON.stringify(result.body));
    }
    active = f;
    assert.equal((await http('/operational-day', foreign.branchId)).status, 403);
    for (const branch of ids) {
      const result = await http('/operational-day', branch); assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.deepEqual(result.body.activity.collectedAmounts, [{ currency: 'DOP', amount: '600.00', payments: 3 }]);
    }
    assert.equal((await q('SELECT count(*)::int n FROM payments WHERE tenant_id=$1', [foreign.tenantId])).rows[0].n, 0);
  });
  await t.test('permiso y alcance separados; consulta/close/reopen/history no conceden bypass', async () => {
    const date = (await http('/operational-day')).body.operationalDate;
    role = 'CUSTOM'; permissions = ['branches.view-all', 'reconciliation.view'];
    assert.deepEqual((await http('/operational-day')).body.capabilities, { canClose: false, canReopen: false });
    assert.equal((await http('/operational-day/close', ids[1], { operationalDate: date })).status, 403);
    permissions = ['reconciliation.view', 'operational-day.close', 'operational-day.reopen'];
    for (const path of ['/operational-day', '/operational-day/history']) assert.equal((await http(path)).status, 403);
    for (const action of ['close', 'reopen']) assert.equal((await http(`/operational-day/${action}`, ids[0], {
      operationalDate: date, ...(action === 'reopen' ? { reason: 'Sin alcance empresarial no hay reapertura' } : {}) })).status, 403);
    assert.equal((await q('SELECT count(*)::int n FROM operational_day_closures WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
    assert.equal((await q("SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'OPERATIONAL_DAY_%'", [f.tenantId])).rows[0].n, 0);
    const accountingBefore = (await q('SELECT id,status FROM accounting_periods WHERE tenant_id=$1 ORDER BY id', [f.tenantId])).rows;
    const journalsBefore = (await q('SELECT count(*)::int n FROM accounting_journal_entries WHERE tenant_id=$1', [f.tenantId])).rows[0].n;
    permissions = ['branches.view-all', 'reconciliation.view', 'operational-day.close', 'operational-day.reopen'];
    assert.equal((await http('/operational-day/close', ids[1], { operationalDate: date })).status, 201);
    assert.equal((await http('/operational-day/close', ids[2], { operationalDate: date })).status, 409);
    const snapshot = (await q('SELECT summary FROM operational_day_closures WHERE tenant_id=$1', [f.tenantId])).rows[0].summary;
    assert.deepEqual(snapshot.collectedAmounts, [{ currency: 'DOP', amount: '600.00', payments: 3 }]);
    assert.equal((await http('/operational-day/reopen', ids[2], { operationalDate: date, reason: 'Revisión autorizada de todas las sucursales' })).status, 200);
    assert.deepEqual((await http('/operational-day/history', ids[1])).body[0].summary, snapshot);
    assert.deepEqual((await q('SELECT id,status FROM accounting_periods WHERE tenant_id=$1 ORDER BY id', [f.tenantId])).rows, accountingBefore);
    assert.equal((await q('SELECT count(*)::int n FROM accounting_journal_entries WHERE tenant_id=$1', [f.tenantId])).rows[0].n, journalsBefore);
    const audits = (await q("SELECT action,count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'OPERATIONAL_DAY_%' GROUP BY action ORDER BY action", [f.tenantId])).rows;
    assert.deepEqual(audits, [{ action: 'OPERATIONAL_DAY_CLOSED', n: 1 }, { action: 'OPERATIONAL_DAY_REOPENED', n: 1 }]);
    // La siguiente consulta ordinaria del pool vuelve al scope de una sucursal.
    const context = await branchContextFor({ tenantId: f.tenantId, userId: f.ownerId, role, permissions } as SessionUser, ids[1]);
    const scoped = await runWithBranchContext(context, () => withTenant(f.tenantId,
      c => c.query('SELECT sum(amount)::text total FROM payments WHERE tenant_id=$1', [f.tenantId])));
    assert.equal(Number(scoped.rows[0].total), 200);
  });
});
