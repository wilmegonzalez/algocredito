import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { pool, withTenant } from '../src/core/database/database.js';
import { config } from '../src/core/config/environment.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { assertFeature, assertLimit } from '../src/modules/subscriptions/effective-entitlements.policy.js';
import { blockModulesOutsidePlan } from '../src/modules/subscriptions/plan-modules.middleware.js';
import { evaluatePlanResource } from '../src/modules/subscriptions/plan-limits.repository.js';
import { resourceLimitError } from '../src/modules/subscriptions/plan-limits.service.js';
import { evaluateLoanCreationLimit } from '../src/modules/loans/loan-limit.service.js';
import { FEATURE_KEYS } from '../src/shared/entitlements.contract.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';

test('entitlements canónicos: trial, HTTP directo, estados, ilimitado y RLS', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const tenant = randomUUID();
  const sql = <T>(work: Parameters<typeof withTenant<T>>[1]) => withTenant(tenant, work);
  await sql(async client => {
    await client.query(`INSERT INTO organizations(id,name,slug,currency,timezone)
      VALUES($1,'Canonical entitlements',$2,'DOP','America/Santo_Domingo')`, [tenant, `ent-${tenant}`]);
    await client.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at)
      SELECT $1,id,'TRIALING',now()+interval '7 days' FROM plans WHERE code='TRIAL'`, [tenant]);
  });
  const app = express();
  // Synthetic authenticated context, scoped to the isolated fixture tenant.
  app.use((req, _res, next) => { (req as AuthenticatedRequest).auth = { tenantId: tenant } as AuthenticatedRequest['auth']; next(); });
  app.use(blockModulesOutsidePlan);
  app.get('/payroll/periods', (_req, res) => res.json({ readOnly: true }));
  app.post('/payroll/periods', (_req, res) => res.status(201).json({ created: true }));
  app.post('/branches', async (_req, res, next) => {
    try {
      await sql(async client => {
        const allowance = await evaluatePlanResource(client, tenant, 'BRANCHES');
        if (!allowance.allowed) throw resourceLimitError('BRANCHES', allowance, allowance.upgradeTo);
      });
      res.status(201).json({ allowed: true });
    } catch (error) { next(error); }
  });
  app.use((error: Error & {status?: number; code?: string}, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(error.status ?? 500).json({ code: error.code, message: error.message });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as {port: number}).port}`;
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1') {
      const client = await pool.connect();
      try { await purgeTenant(client, tenant); } finally { client.release(); }
    }
    await pool.end();
  });
  const resolved = () => sql(client => getEffectiveEntitlements(client, tenant));

  await t.test('trial conserva cinco cupos y seis módulos excluidos', async () => {
    const effective = await resolved();
    assert.equal(effective.source, 'LOCAL_LEGACY'); assert.equal(effective.scope, 'TRIAL');
    assert.equal(effective.canWrite, true);
    assert.deepEqual(effective.limits, { users: 1, clients: 5, activeLoans: 5, branches: 1, loanProducts: 3 });
    assert.equal(effective.features.payroll, false); assert.equal(effective.features.reporting, true);
    assertLimit(effective, 'activeLoans', 4);
    assert.throws(() => assertLimit(effective, 'activeLoans', 5), { code: 'ENTITLEMENT_LIMIT_REACHED' });
  });
  await t.test('llamada HTTP directa bloquea nómina; lectura permanece disponible', async () => {
    const response = await fetch(origin + '/payroll/periods', { method: 'POST' });
    assert.equal(response.status, 402); assert.equal((await response.json() as {code: string}).code, 'MODULE_NOT_IN_PLAN');
    const read = await fetch(origin + '/payroll/periods');
    assert.equal(read.status, 200); assert.equal(read.headers.get('X-Module-Read-Only'), 'payroll');
  });
  await t.test('API de recursos rechaza límite alcanzado y admite debajo del límite', async () => {
    const response = await fetch(origin + '/branches', { method: 'POST' });
    assert.equal(response.status, 403); assert.equal((await response.json() as {code: string}).code, 'TRIAL_BRANCH_LIMIT');
    const clients = await sql(client => evaluatePlanResource(client, tenant, 'CLIENTS'));
    assert.equal(clients.allowed, true); assert.equal(clients.used, 0); assert.equal(clients.limit, 5);
  });
  await t.test('registro AlgoBack sin contrato usa la misma prueba y RLS aísla datos', async () => {
    await sql(client => client.query("UPDATE subscriptions SET billing_authority='ALGOBACK' WHERE tenant_id=$1", [tenant]));
    assert.equal((await resolved()).source, 'REGISTRATION_TRIAL');
    assert.equal((await resolved()).limits.activeLoans, 5);
    const absent = await withTenant(randomUUID(), client => getEffectiveEntitlements(client, tenant));
    assert.equal(absent.canWrite, false); assert.equal(absent.source, 'UNAVAILABLE');
  });
  await t.test('plan activo, suspendido, cancelado y vencido conservan semántica', async () => {
    await sql(client => client.query(`UPDATE subscriptions SET billing_authority='LOCAL_LEGACY',
      plan_id=(SELECT id FROM plans WHERE code='ENTERPRISE'),status='ACTIVE',current_period_ends_at=now()+interval '30 days'
      WHERE tenant_id=$1`, [tenant]));
    const full = await resolved();
    for (const key of FEATURE_KEYS) assert.equal(full.features[key], true);
    assertFeature(full, 'payroll'); assertLimit(full, 'users', 100000);
    assert.equal(full.limits.activeLoans, null);
    assert.equal(evaluateLoanCreationLimit({ subscriptionStatus: 'ACTIVE', activeLoans: 100000,
      trialLoanLimit: 5, maxActiveLoans: full.limits.activeLoans }).allowed, true);
    const allowed = await fetch(origin + '/payroll/periods', { method: 'POST' }); assert.equal(allowed.status, 201);
    for (const status of ['SUSPENDED', 'CANCELLED', 'EXPIRED', 'PAST_DUE']) {
      await sql(client => client.query('UPDATE subscriptions SET status=$2 WHERE tenant_id=$1', [tenant, status]));
      const readOnly = await resolved(); assert.equal(readOnly.canWrite, false, status);
      assert.throws(() => assertFeature(readOnly, 'payroll'), { code: 'SUBSCRIPTION_READ_ONLY' });
      await assert.rejects(sql(client => evaluatePlanResource(client, tenant, 'USERS')), { code: 'SUBSCRIPTION_READ_ONLY' });
    }
    await sql(client => client.query("UPDATE subscriptions SET status='ACTIVE',current_period_ends_at=now()-interval '1 day' WHERE tenant_id=$1", [tenant]));
    assert.equal((await resolved()).canWrite, false);
  });
  await t.test('ON_PREMISES conserva capacidad completa sin consultar una suscripción', async () => {
    const original = config.DEPLOYMENT.subscriptionsEnabled;
    try {
      config.DEPLOYMENT.subscriptionsEnabled = false;
      const effective = await resolved(); assert.equal(effective.source, 'ON_PREMISES');
      assert.equal(effective.canWrite, true); assert.equal(effective.limits.users, null);
    } finally { config.DEPLOYMENT.subscriptionsEnabled = original; }
  });
});
