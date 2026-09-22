import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

test('DEV: catálogo real, cinco cupos, aislamiento y restauración sin mutación financiera', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async () => {
  process.env.NODE_ENV = 'test';
  process.env.DEV_SUBSCRIPTION_SIMULATOR = 'true';
  process.env.SUBSCRIPTION_BILLING_AUTHORITY = 'LOCAL';
  process.env.BILLING_PROVIDER = 'NONE';
  const { selectSimulation, devSimulation, clearSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  const { evaluatePlanResource } = await import('../src/modules/subscriptions/plan-limits.repository.js');
  const { refreshSubscriptionAccess } = await import('../src/modules/subscriptions/subscription-policy.service.js');
  const { evaluateLoanCreationLimit } = await import('../src/modules/loans/loan-limit.service.js');
  const pool = new pg.Pool({ connectionString: process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL });
  const client = await pool.connect();
  const tenant = randomUUID();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO organizations(id,name,slug,currency,timezone) VALUES($1,'DEV entitlement',$2,'DOP','UTC')`, [tenant, `dev-${tenant}`]);
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    await client.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at) SELECT $1,id,'TRIALING',now()+interval '7 days' FROM plans WHERE code='TRIAL'`, [tenant]);
    const before = await client.query('SELECT * FROM subscriptions WHERE tenant_id=$1', [tenant]);
    for (const plan of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE'] as const) {
      await selectSimulation(client, tenant, { plan, cycle:'YEARLY',status:'ACTIVE',usage:{ users:10_000,clients:10_000,loans:10_000,branches:10_000,loanProducts:10_000 } });
      const simulation = devSimulation(tenant)!;
      assert.equal(simulation.plan, plan);
      assert.equal(devSimulation(randomUUID()), null);
      for (const [resource,key] of [['USERS','users'],['CLIENTS','clients'],['BRANCHES','branches'],['LOAN_PRODUCTS','loanProducts']] as const) {
        const decision = await evaluatePlanResource(client,tenant,resource);
        assert.equal(decision.limit,simulation.limits[key]);
        assert.equal(
          decision.allowed,
          simulation.limits[key] === null || 10_000 < simulation.limits[key]!
        );
        assert.equal(decision.used,10_000);
      }
      const access = await refreshSubscriptionAccess(client,tenant);
      assert.equal(access!.planCode,plan);
      assert.equal(access!.planRestrictions.limits.loans,simulation.limits.loans);
      assert.equal(access!.planRestrictions.usage.loans,10_000);
      assert.equal(evaluateLoanCreationLimit({ subscriptionStatus: simulation.status,
        activeLoans: access!.planRestrictions.usage.loans, trialLoanLimit: 5,
        maxActiveLoans: simulation.limits.loans }).allowed,['ADVANCED','ENTERPRISE'].includes(plan));
      assert.equal(access!.canWrite,true);
      assert.equal(access!.planRestrictions.blockedModules.length,
        plan==='ESSENTIAL'?6:plan==='PROFESSIONAL'?3:0);
    }
    await selectSimulation(client,tenant,{ plan:'PROFESSIONAL',cycle:'MONTHLY',status:'SUSPENDED',usage:{users:0,clients:0,loans:0,branches:0,loanProducts:0} });
    assert.equal((await refreshSubscriptionAccess(client,tenant))!.canWrite,false);
    clearSimulation(tenant);
    assert.equal(devSimulation(tenant),null);
    assert.deepEqual((await client.query('SELECT * FROM subscriptions WHERE tenant_id=$1',[tenant])).rows,before.rows);
  } finally { clearSimulation(tenant); await client.query('ROLLBACK'); client.release(); await pool.end(); }
});
