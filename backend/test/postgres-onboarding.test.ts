import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express, { type Request } from 'express';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { createDefaultTenantRoles } from '../src/core/security/permissions.js';
import type { AuthenticatedRequest, SessionUser } from '../src/shared/types.js';
import { initializeOnboarding } from '../src/modules/onboarding/onboarding.repository.js';
import { onboardingRouter } from '../src/modules/onboarding/onboarding.routes.js';
import * as service from '../src/modules/onboarding/onboarding.service.js';
import { create as createBranch } from '../src/modules/branches/branches.service.js';
import type { OnboardingCommand } from '../src/modules/onboarding/onboarding.rules.js';
test('Cloud onboarding persists tenant progress without rebuilding settings', { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  t.after(() => pool.end());
  async function fixture(initialize = true) {
    const tenant = randomUUID(), user = randomUUID();
    await withTenant(tenant, async (sql) => {
      await sql.query("INSERT INTO organizations(id,name,slug,legal_name,address,contact_email,contact_phone) VALUES($1,'Onboarding test',$2,'Onboarding SRL','Calle 1','onboarding@example.test','8095550100')", [tenant, `onboarding-${tenant}`]);
      await createDefaultTenantRoles(sql, tenant);
      await sql.query("INSERT INTO users(id,name,email,password_hash,username) VALUES($1,'Owner',$2,'synthetic-never-login',$3)", [user, `${user}@example.test`, `user_${user}`]);
      await sql.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'", [tenant, user]);
      if(initialize)
        await initializeOnboarding(sql, tenant);
    });
    const auth = { tenantId: tenant, userId: user, role: 'OWNER', permissions: ['*'] } as SessionUser;
    const req = (body: unknown = {}): Request => ({ auth, body } as AuthenticatedRequest);
    return { tenant, user, auth, req, read: () => service.status(req()), change: (body: OnboardingCommand) => service.update(req(body)) };
  }
  await t.test('first entry recognizes existing principal, owner and roles without duplication', async () => {
    const f = await fixture(), before = await f.read();
    assert.equal(before.progress?.step, 'WELCOME');
    assert.equal(before.facts.activeBranches, 1);
    assert.equal(before.facts.activeMembers, 1);
    assert.ok(before.facts.roles >= 4);
    await withTenant(f.tenant, sql => initializeOnboarding(sql, f.tenant));
    assert.deepEqual((await f.read()).progress, before.progress);
  });
  await t.test('a new request/session resumes the same persisted step and rejects another tenant in body', async () => {
    const f = await fixture(), other = await fixture();
    await f.change({ action: 'NEXT', step: 'WELCOME', revision: 0 });
    assert.equal((await service.status(f.req())).progress?.step, 'COMPANY');
    assert.equal((await other.read()).progress?.step, 'WELCOME');
    await assert.rejects(service.update(f.req({ action: 'GO', step: 'TEAM', revision: 1, tenantId: other.tenant })));
    assert.equal((await other.read()).progress?.revision, 0);
  });
  await t.test('duplicate advances are idempotent and concurrent different edits cannot overwrite one another', async () => {
    const f = await fixture();
    const next = { action: 'NEXT', step: 'WELCOME', revision: 0 } as const;
    const [a, b] = await Promise.all([f.change(next), f.change(next)]);
    assert.deepEqual(a.progress, b.progress);
    const count = await withTenant(f.tenant, sql => sql.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='TENANT_ONBOARDING_PROGRESS'", [f.tenant]));
    assert.equal(count.rows[0].n, 1);
    const results = await Promise.allSettled([f.change({ action: 'GO', step: 'TEAM', revision: 1 }), f.change({ action: 'GO', step: 'BRANCHES', revision: 1 })]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  });
  await t.test('missing company data cannot be skipped or completed; existing readiness seal remains unchanged', async () => {
    const f = await fixture();
    await f.change({ action: 'NEXT', step: 'WELCOME', revision: 0 });
    await withTenant(f.tenant, sql => sql.query('UPDATE organizations SET address=NULL WHERE id=$1', [f.tenant]));
    await assert.rejects(f.change({ action: 'NEXT', step: 'COMPANY', revision: 1 }), /Completa/);
    await assert.rejects(f.change({ action: 'SKIP', step: 'COMPANY', revision: 1 }), /opcional/);
    await assert.rejects(f.change({ action: 'COMPLETE', revision: 1 }), /Revisa/);
  });
  await t.test('optional steps may be deferred, completion stays durable and repeating does not duplicate audit', async () => {
    const f = await fixture();
    let state = (await f.read()).progress!;
    for(const step of ['WELCOME', 'COMPANY', 'BRANCHES'] as const)
      state = (await f.change({ action: 'NEXT', step, revision: state.revision })).progress;
    for(const step of ['TEAM', 'SETTINGS'] as const)
      state = (await f.change({ action: 'SKIP', step, revision: state.revision })).progress;
    const done = await f.change({ action: 'COMPLETE', revision: state.revision });
    assert.ok(done.progress.completedAt);
    assert.deepEqual((await f.change({ action: 'COMPLETE', revision: state.revision })).progress, done.progress);
    const db = await withTenant(f.tenant, sql => sql.query(`SELECT setup_completed_at,(SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action='TENANT_ONBOARDING_COMPLETED') AS n FROM organizations WHERE id=$1`, [f.tenant]));
    assert.equal(db.rows[0].setup_completed_at, null);
    assert.equal(db.rows[0].n, 1);
    assert.equal((await f.read()).facts.activeBranches, 1);
  });
  await t.test('existing organizations do not start automatically, and ON_PREMISES rejects the wizard', async () => {
    const f = await fixture(false);
    assert.equal((await f.read()).progress, null);
    assert.equal((await f.change({ action: 'START', revision: 0 })).progress.step, 'WELCOME');
    const before = config.DEPLOYMENT;
    config.DEPLOYMENT = { ...before, deploymentMode: 'ON_PREMISES' };
    try {
      await assert.rejects(f.read(), (error: {
        status: number;
      }) => error.status === 404);
    }
    finally {
      config.DEPLOYMENT = before;
    }
  });
  await t.test('existing branch creation still enforces the current trial limit', async () => {
    const f = await fixture();
    await withTenant(f.tenant, sql => sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at,billing_authority)
   SELECT $1,id,'TRIALING',now()+interval '7 days','LOCAL_LEGACY' FROM plans WHERE code='TRIAL'`, [f.tenant]));
    await assert.rejects(createBranch(f.req({
      code: 'SECOND', name: 'Sucursal adicional', description: null, phone: null, email: null,
      address: null, province: null, municipality: null, sector: null, timezone: 'America/Santo_Domingo'
    })), (error: {
      status: number;
      code: string;
    }) => error.status === 403 && error.code.includes('LIMIT'));
    assert.equal((await f.read()).facts.activeBranches, 1);
  });
  await t.test('backend checks permissions for reads and writes even without router middleware', async () => {
    const f = await fixture(), request = f.req();
    (request as AuthenticatedRequest).auth = { ...f.auth, permissions: ['organization.view'] };
    await assert.rejects(service.status(request), (error: {
      status: number;
    }) => error.status === 403);
    await assert.rejects(service.update(request), (error: {
      status: number;
    }) => error.status === 403);
  });
  await t.test('HTTP routes enforce permission and strict body with tenant resolved only from auth', async () => {
    const f = await fixture();
    let permitted = false;
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as AuthenticatedRequest).auth = { ...f.auth, permissions: permitted ? ['organization.manage'] : ['organization.view'] }; next(); });
    app.use(onboardingRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(done => server.once('listening', done));
    try {
      const port = (server.address() as {
        port: number;
      }).port, base = `http://127.0.0.1:${port}/onboarding`;
      assert.equal((await fetch(base)).status, 403);
      assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'START', revision: 0 }) })).status, 403);
      permitted = true;
      assert.equal((await fetch(base)).status, 200);
    }
    finally {
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
    }
  });
});
