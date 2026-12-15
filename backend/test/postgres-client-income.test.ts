import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { seedCashTenant } from './helpers/cash-fixture.js';
import { withRestrictedRuntime } from './helpers/restricted-runtime.js';

test('Sueldo del perfil, alcance, versiones y evaluación histórica en PostgreSQL', {
  skip: process.env.LOCAL_UI_CLIENT_INCOME !== '1' || process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  t.after(() => pool.end());
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { runWithClientActor } = await import('../src/core/security/client-access.js');
  const { customersRouter } = await import('../src/modules/customers/customers.routes.js');
  const { loansRouter } = await import('../src/modules/loans/loans.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const owner = await pool.connect();
  const clientId = randomUUID();
  const erasableId = randomUUID();
  const loanId = randomUUID();
  const otherBranchId = randomUUID();
  let fixture;
  let other;
  try {
    other = await seedCashTenant(owner, { label: 'Ingreso externo sintético' });
    fixture = await seedCashTenant(owner, { label: 'Ingreso local sintético' });
    await owner.query(`INSERT INTO clients
      (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
       policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      SELECT id,$3,'Persona','Sintética','8095550100','ACTIVE','APPROVED',$4,$4,now(),$5,'{}',$6,$6
      FROM unnest(ARRAY[$1,$2]::uuid[]) AS ids(id)`,
    [clientId, erasableId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
    await owner.query(`INSERT INTO branches(id,tenant_id,code,name,currency,timezone,is_main,status)
      VALUES($1,$2,'ING-OTRA','Sucursal sintética','DOP','America/Santo_Domingo',false,'ACTIVE')`, [otherBranchId, fixture.tenantId]);
    await owner.query(`INSERT INTO loans
      (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,
       frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
       policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,'ING-SINTETICO','DOP',1000,0,2,'MONTHLY',current_date+30,0,1000,
        'PENDING_APPROVAL',$4,$5,'{}',$6,$6)`,
    [loanId, fixture.tenantId, clientId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
  } finally { owner.release(); }

  const reader = ['clients.view', 'clients.income.view', 'loans.view'];
  const editor = [...reader, 'clients.edit', 'clients.income.edit', 'loans.edit'];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actor = req.get('x-test-actor');
    const company = actor === 'other' ? other : fixture;
    const branchContext = actor === 'branch'
      ? { mode: 'BRANCH' as const, branchId: otherBranchId, canViewAll: false, allowedBranchIds: [otherBranchId], branches: [] }
      : company.branchContext;
    const permissions = actor === 'owner' ? [...editor, 'clients.scope.legacy']
      : actor === 'hidden' ? ['clients.view', 'clients.scope.legacy', 'loans.view']
      : actor === 'assigned' ? [...reader, 'clients.scope.portfolio', 'portfolio.assigned'] : [...reader, 'clients.scope.legacy'];
    const auth = {
      tenantId: company.tenantId, userId: actor === 'assigned' ? fixture.officerId : company.ownerId,
      role: 'CUSTOM', permissions
    };
    Object.assign(req, { auth, branchContext });
    runWithClientActor(auth, () => runWithBranchContext(branchContext, next));
  });
  app.use(customersRouter, loansRouter, errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const incomePath = `/clients/${clientId}/income`;
    const assessments = `/loans/${loanId}/credit-assessments`;
    const call = (actor: string, path: string, body?: object) => fetch(origin + path, {
      method: body ? 'POST' : 'GET', headers: { 'x-test-actor': actor, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const salary = { amount: '12000.50', currency: 'DOP', frequency: 'BIWEEKLY' };
    const effectiveOn = '2025-01-01';
    const first = { expectedVersion: 0, effectiveOn, reason: 'Alta sintética de ingreso', salary };

    await t.test('distingue falta de registro y comprueba RBAC, empresa, sucursal y cartera', async () => {
      assert.equal((await (await call('reader', incomePath)).json() as { current: unknown }).current, null);
      assert.equal((await call('hidden', incomePath)).status, 403);
      const restricted = await (await call('hidden', incomePath + '?assessment=true')).json() as { canRead: boolean; current: unknown };
      assert.equal(restricted.canRead, false);
      assert.equal(restricted.current, null);
      assert.equal((await call('reader', incomePath, first)).status, 403);
      for (const actor of ['other', 'branch', 'assigned']) assert.equal((await call(actor, incomePath)).status, 404);
      const redacted = await call('reader', `/clients/${clientId}`);
      assert.equal(redacted.status, 200);
      assert.doesNotMatch(await redacted.text(), /monthlyAmount|salary|effectiveOn/);
    });

    await t.test('valida precisión y fechas, registra una sola versión concurrente y audita sin importe', async () => {
      assert.equal((await call('owner', incomePath, { ...first, effectiveOn: '2026-02-30' })).status, 400);
      assert.equal((await call('owner', incomePath, { ...first, effectiveOn: '2099-01-01' })).status, 422);
      assert.equal((await call('owner', incomePath, { ...first, salary: { ...salary, amount: '1.001' } })).status, 400);
      const attempts = await Promise.all([call('owner', incomePath, first), call('owner', incomePath, first)]);
      assert.deepEqual(attempts.map(result => result.status).sort(), [201, 409]);
      const result = await (await call('reader', incomePath + '?history=true')).json() as
        { current: { version: number; monthlyAmount: string }; items: unknown[] };
      assert.equal(result.current.version, 1);
      assert.equal(result.current.monthlyAmount, '26001.08');
      assert.equal(result.items.length, 1);
      const events = await runWithBranchContext(fixture.branchContext, () => withTenant(fixture.tenantId, db =>
        db.query("SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='CLIENT_INCOME_RECORDED'",
          [fixture.tenantId, clientId])));
      assert.equal(events.rowCount, 1);
      assert.doesNotMatch(JSON.stringify(events.rows), /12000|salary|incomeAmount|monthlyAmount/);
    });

    await t.test('captura el sueldo en el servidor, rechaza versiones obsoletas y protege el histórico', async () => {
      const evaluation = {
        idempotencyKey: randomUUID(), expectedVersion: 0, reason: 'Revisión sintética',
        entries: [], reviewDate: null, sources: '', observations: '', scenarios: [], selectedScenario: null, documentIds: []
      };
      assert.equal((await call('owner', assessments, evaluation)).status, 400);
      assert.equal((await call('owner', assessments, { ...evaluation, profileIncomeRef: { clientId: erasableId, version: 1 } })).status, 409);
      assert.equal((await call('owner', assessments, { ...evaluation, profileIncomeRef: { clientId, version: null } })).status, 409);
      assert.equal((await call('owner', assessments, { ...evaluation, profileIncomeRef: { clientId, version: 1 }, entries: [
        { kind: 'income', amount: 99999, currency: 'DOP' }
      ] })).status, 400);
      const accepted = await call('owner', assessments, { ...evaluation, profileIncomeRef: { clientId, version: 1 } });
      assert.equal(accepted.status, 201, await accepted.clone().text());
      assert.equal((await call('owner', incomePath, { ...first, expectedVersion: 1, salary: null })).status, 201);
      const profile = await (await call('reader', incomePath + '?history=true')).json() as { current: { amount: string | null }; items: unknown[] };
      assert.equal(profile.current.amount, null);
      assert.equal(profile.items.length, 2);
      const details = await (await call('reader', assessments + '/1')).text();
      assert.match(details, /26001.08/);
      assert.doesNotMatch(await (await call('hidden', assessments + '/1')).text(), /26001|12000|profileIncome/);
    });

    await t.test('runtime no puede editar ni borrar versiones activas y elimina el sueldo al anonimizar', async () => {
      assert.equal((await call('owner', `/clients/${erasableId}/income`, first)).status, 201);
      await runWithBranchContext(fixture.branchContext, async () => {
        await assert.rejects(withRestrictedRuntime(fixture.tenantId, db => db.query(
          'UPDATE client_income_versions SET amount=100 WHERE client_id=$1', [erasableId])), /permission denied/);
        await withRestrictedRuntime(fixture.tenantId, async db => {
          assert.equal((await db.query('DELETE FROM client_income_versions WHERE client_id=$1', [erasableId])).rowCount, 0);
          await db.query(`UPDATE clients SET is_anonymized=true, anonymized_at=now(), anonymized_by=$2,
             is_archived=true, archived_at=now(), archived_by=$2, archive_reason='Anonimización sintética',
             status='INACTIVE', approval_status='REJECTED', reviewed_by=NULL, reviewed_at=NULL
             WHERE id=$1`, [erasableId, fixture.ownerId]);
          assert.equal((await db.query('SELECT 1 FROM client_income_versions WHERE client_id=$1', [erasableId])).rowCount, 0);
        });
      });
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
