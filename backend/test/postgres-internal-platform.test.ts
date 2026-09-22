import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { closeDatabase } from '../src/core/database/database.js';
import { config } from '../src/core/config/environment.js';
import { InternalPlatformError } from '../src/modules/internal-platform/internal-platform.errors.js';
import { internalPlatformRepository as repository } from '../src/modules/internal-platform/internal-platform.repository.js';
import * as service from '../src/modules/internal-platform/internal-platform.service.js';
import type { InternalMachinePrincipal } from '../src/modules/internal-platform/internal-platform.types.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

async function tenantContext(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id',$1,false),
            set_config('app.branch_scope_enabled','false',false),
            set_config('app.branch_all','true',false),
            set_config('app.branch_ids','',false)`,
    [tenantId]
  );
}

function principal(
  idempotencyKey: string | null = null,
  body: unknown = {}
): InternalMachinePrincipal {
  return {
    clientId: 'control-plane-postgres-test',
    keyId: 'integration-key',
    correlationId: randomUUID(),
    actorId: idempotencyKey ? randomUUID() : null,
    idempotencyKey,
    bodyHash: createHash('sha256').update(JSON.stringify(body)).digest('hex')
  };
}

function mutation(
  tenantId: string,
  idempotencyKey: string,
  reason: string,
  body: unknown = {}
) {
  return {
    tenantId,
    principal: principal(idempotencyKey, body),
    reason,
    requestId: randomUUID(),
    ipAddress: '127.0.0.1',
    userAgent: 'algocredito-postgres-test'
  };
}

test('PostgreSQL: API interna preserva fuente SaaS, aislamiento, concurrencia e auditoría', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 5 });
  const setup = await pool.connect();
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  try {
    // Lo que esta prueba necesita es que el esquema incluya el 112, no que se
    // haya quedado exactamente ahí: fijar el máximo convertía cualquier
    // migración posterior de cualquier módulo en un fallo de la API interna.
    await assertSchemaIncludes(setup, 112);
    const plans = await setup.query<{ id: string; code: string }>(
      `SELECT id,code FROM plans WHERE code IN ('TRIAL','ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE')`
    );
    const plan = new Map(plans.rows.map((row) => [row.code, row.id]));
    for (const code of ['TRIAL','ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE']) {
      assert.ok(plan.get(code), code);
    }

    await setup.query(
      `INSERT INTO organizations (id,name,slug,legal_name)
       VALUES ($1,'Control Plane A',$2,'Control Plane A SRL'),
              ($3,'Control Plane B',$4,'Control Plane B SRL')`,
      [tenantId, `cp-a-${suffix}`, otherTenantId, `cp-b-${suffix}`]
    );
    for (const id of [tenantId, otherTenantId]) {
      await tenantContext(setup, id);
      const subscription = await setup.query<{ id: string; created_at: Date; trial_ends_at: Date }>(
        `INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
         VALUES ($1,$2,'TRIALING',CURRENT_TIMESTAMP + interval '14 days')
         RETURNING id,created_at,trial_ends_at`,
        [id, plan.get('TRIAL')]
      );
      await setup.query(
        `INSERT INTO subscription_trial_periods
           (tenant_id,subscription_id,starts_at,ends_at,grant_type)
         VALUES ($1,$2,$3,$4,'INITIAL_REGISTRATION')`,
        [
          id,
          subscription.rows[0].id,
          subscription.rows[0].created_at,
          subscription.rows[0].trial_ends_at
        ]
      );
    }

    const readPrincipal = principal();
    const tenant = await service.getTenant(tenantId, readPrincipal, {
      requestId: randomUUID(),
      ipAddress: '127.0.0.1',
      userAgent: 'algocredito-postgres-test'
    });
    assert.equal(tenant.tenantId, tenantId);
    assert.equal(tenant.legalName, 'Control Plane A SRL');
    assert.equal(tenant.status, 'ACTIVE');
    assert.equal(tenant.trial?.active, true);
    assert.equal(tenant.trial?.daysRemaining, 14);
    assert.equal(tenant.trialHistory.length, 1);
    assert.equal('clients' in tenant, false);
    assert.equal('loans' in tenant, false);
    assert.equal('payments' in tenant, false);

    const overview = await service.getTenantOverview(tenantId, readPrincipal, {
      requestId: randomUUID(),
      ipAddress: '127.0.0.1',
      userAgent: 'algocredito-postgres-test'
    });
    assert.equal(overview.tenantId, tenantId);
    assert.equal(overview.usage.clients.total, 0);
    assert.equal(overview.usage.loans.total, 0);
    assert.equal(overview.storage.bytesUsed, 0);
    assert.equal(['HEALTHY', 'WARNING', 'CRITICAL'].includes(overview.overallStatus), true);
    assert.equal('clientNames' in overview, false);
    assert.equal('loanBalances' in overview, false);

    const beforeExtension = await repository.withTenant(tenantId, async (client) => {
      const result = await client.query<{ ends_at: Date }>(
        'SELECT ends_at FROM subscription_trial_periods WHERE tenant_id=$1 AND closed_at IS NULL',
        [tenantId]
      );
      return result.rows[0].ends_at;
    });
    const extendKey = `trial-extend-${randomUUID()}`;
    const extendInput = {
      ...mutation(tenantId, extendKey, 'Extensión comercial autorizada.', { days: 7 }),
      days: 7,
      metadata: { days: 7 }
    };
    const extension = await service.extendTrial(extendInput);
    assert.equal(extension.replayed, false);
    const replay = await service.extendTrial(extendInput);
    assert.equal(replay.replayed, true);
    const afterExtension = new Date(
      (replay.body as { trial: { endsAt: string } }).trial.endsAt
    );
    assert.equal(afterExtension.getTime() - beforeExtension.getTime(), 7 * 86_400_000);
    await assert.rejects(
      service.extendTrial({
        ...extendInput,
        principal: { ...extendInput.principal, bodyHash: 'f'.repeat(64) },
        days: 14
      }),
      (error: unknown) => error instanceof InternalPlatformError
        && error.code === 'IDEMPOTENCY_KEY_REUSED'
    );
    const otherTenantExtension = await service.extendTrial({
      ...extendInput,
      tenantId: otherTenantId,
      requestId: randomUUID()
    });
    assert.equal(
      otherTenantExtension.replayed,
      false,
      'Idempotencia queda aislada por tenant sin revelar claves ajenas.'
    );

    const auditAfterReplay = await setup.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM internal_platform_audit_log
       WHERE tenant_id=$1 AND action='PLATFORM_TRIAL_EXTENDED' AND outcome='SUCCESS'`,
      [tenantId]
    );
    assert.equal(auditAfterReplay.rows[0].count, 1, 'El replay no duplica auditoría ni mutación.');

    await assert.rejects(
      service.grantTrial14Days(
        mutation(tenantId, `grant-active-${randomUUID()}`, 'Nueva prueba solicitada.')
      ),
      (error: unknown) => error instanceof InternalPlatformError
        && error.code === 'ACTIVE_TRIAL_EXISTS'
    );

    await repository.withTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE subscription_trial_periods
         SET starts_at=CURRENT_TIMESTAMP - interval '30 days',
             ends_at=CURRENT_TIMESTAMP - interval '1 day',
             closed_at=CURRENT_TIMESTAMP - interval '1 day'
         WHERE tenant_id=$1 AND closed_at IS NULL`,
        [tenantId]
      );
      await client.query(
        `UPDATE subscriptions SET status='PAST_DUE',
          trial_ends_at=CURRENT_TIMESTAMP - interval '1 day'
         WHERE tenant_id=$1`,
        [tenantId]
      );
    });

    const grants = await Promise.allSettled([
      service.grantTrial14Days(
        mutation(tenantId, `grant-concurrent-a-${randomUUID()}`, 'Nueva prueba aprobada A.')
      ),
      service.grantTrial14Days(
        mutation(tenantId, `grant-concurrent-b-${randomUUID()}`, 'Nueva prueba aprobada B.')
      )
    ]);
    assert.equal(grants.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(grants.filter((result) => result.status === 'rejected').length, 1);
    const history = await repository.withTenant(tenantId, (client) => client.query<{
      total: number;
      open: number;
      duration: number;
    }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE closed_at IS NULL)::int AS open,
              max(EXTRACT(EPOCH FROM (ends_at-starts_at)))
                FILTER (WHERE grant_type='CONTROL_PLANE_REGRANT')::float AS duration
       FROM subscription_trial_periods WHERE tenant_id=$1`,
      [tenantId]
    ));
    assert.equal(history.rows[0].total, 2, 'El trial anterior se conserva.');
    assert.equal(history.rows[0].open, 1, 'Solo existe un trial abierto.');
    assert.equal(history.rows[0].duration, 14 * 86_400);
    const regrantedPlan = await repository.withTenant(tenantId, (client) => client.query<{ code: string }>(
      `SELECT plan.code FROM subscriptions subscription
       JOIN plans plan ON plan.id=subscription.plan_id
       WHERE subscription.tenant_id=$1`,
      [tenantId]
    ));
    assert.equal(regrantedPlan.rows[0]?.code, 'TRIAL', 'extender/reactivar trial nunca concede ESSENTIAL');

    const suspendKey = `suspend-${randomUUID()}`;
    const suspendInput = mutation(
      tenantId,
      suspendKey,
      'Incumplimiento administrativo confirmado.'
    );
    const suspended = await service.suspend(suspendInput);
    assert.equal((suspended.body as { status: string }).status, 'SUSPENDED');
    const suspendedReplay = await service.suspend(suspendInput);
    assert.equal(suspendedReplay.replayed, true);
    const reactivated = await service.reactivate(
      mutation(tenantId, `reactivate-${randomUUID()}`, 'Suspensión administrativa resuelta.')
    );
    assert.equal((reactivated.body as { status: string }).status, 'ACTIVE');

    await repository.withTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE subscription_trial_periods
         SET closed_at=GREATEST(starts_at,CURRENT_TIMESTAMP)
         WHERE tenant_id=$1 AND closed_at IS NULL`,
        [tenantId]
      );
      await client.query(
        `UPDATE subscriptions SET plan_id=$2,status='ACTIVE',trial_ends_at=NULL,
          current_period_ends_at=CURRENT_TIMESTAMP + interval '10 days'
         WHERE tenant_id=$1`,
        [tenantId, plan.get('PROFESSIONAL')]
      );
    });
    const subscriptionBefore = await repository.withTenant(tenantId, async (client) => {
      const result = await client.query<{ current_period_ends_at: Date }>(
        'SELECT current_period_ends_at FROM subscriptions WHERE tenant_id=$1',
        [tenantId]
      );
      return result.rows[0].current_period_ends_at;
    });
    await service.extendSubscription({
      ...mutation(tenantId, `subscription-extend-${randomUUID()}`, 'Extensión pagada autorizada.', { days: 30 }),
      days: 30,
      metadata: { days: 30 }
    });
    const changed = await service.changeSubscriptionPlan({
      ...mutation(tenantId, `change-plan-${randomUUID()}`, 'Cambio comercial autorizado.', { planCode: 'ENTERPRISE' }),
      planCode: 'ENTERPRISE',
      metadata: { planCode: 'ENTERPRISE' }
    });
    const subscription = (changed.body as {
      subscription: { plan: { code: string }; currentPeriodEndsAt: string };
    }).subscription;
    assert.equal(subscription.plan.code, 'ENTERPRISE');
    assert.equal(
      new Date(subscription.currentPeriodEndsAt).getTime() - subscriptionBefore.getTime(),
      30 * 86_400_000
    );
    const subscriptionRead = await service.getTenantSubscription(
      tenantId,
      principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(subscriptionRead.tenantId, tenantId);
    assert.equal(subscriptionRead.subscription?.plan?.code, 'ENTERPRISE');

    const originalAuthority = config.SUBSCRIPTION_BILLING_AUTHORITY;
    config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
    try {
      await assert.rejects(
        Promise.resolve().then(() => service.changeSubscriptionPlan({
          ...mutation(tenantId, `algoback-direct-plan-${randomUUID()}`, 'Intento directo bloqueado.', { planCode: 'ESSENTIAL' }),
          planCode: 'ESSENTIAL',
          metadata: { planCode: 'ESSENTIAL' }
        })),
        (error: unknown) => error instanceof InternalPlatformError
          && error.code === 'ALGOBACK_PLAN_CHANGE_REQUIRED'
      );
    } finally {
      config.SUBSCRIPTION_BILLING_AUTHORITY = originalAuthority;
    }

    await repository.withTenant(otherTenantId, async (client) => {
      await client.query(
        `UPDATE subscriptions
         SET plan_id=$2,status='ACTIVE',trial_ends_at=NULL,current_period_ends_at=NULL
         WHERE tenant_id=$1`,
        [otherTenantId, plan.get('PROFESSIONAL')]
      );
    });
    const activeWithoutExpiry = await service.getTenant(
      otherTenantId,
      principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(activeWithoutExpiry.subscription?.status, 'ACTIVE');
    assert.equal(activeWithoutExpiry.subscription?.currentPeriodEndsAt, null);
    assert.equal(activeWithoutExpiry.subscription?.daysRemaining, 0);
    assert.equal(activeWithoutExpiry.subscription?.extension.allowed, false);
    assert.equal(
      activeWithoutExpiry.subscription?.extension.blockedReason,
      'CURRENT_PERIOD_END_REQUIRED'
    );
    await assert.rejects(
      service.extendSubscription({
        ...mutation(
          otherTenantId,
          `subscription-null-${randomUUID()}`,
          'Intento sin fecha base.',
          { days: 14 }
        ),
        days: 14,
        metadata: { days: 14 }
      }),
      (error: unknown) => error instanceof InternalPlatformError
        && error.code === 'CURRENT_PERIOD_END_REQUIRED'
    );

    const expiredOriginal = await repository.withTenant(otherTenantId, async (client) => {
      const result = await client.query<{ current_period_ends_at: Date }>(
        `UPDATE subscriptions
         SET status='PAST_DUE',current_period_ends_at=CURRENT_TIMESTAMP - interval '30 days'
         WHERE tenant_id=$1
         RETURNING current_period_ends_at`,
        [otherTenantId]
      );
      return result.rows[0].current_period_ends_at;
    });
    const expiredExtension = await service.extendSubscription({
      ...mutation(
        otherTenantId,
        `subscription-expired-${randomUUID()}`,
        'Extensión sobre vencimiento histórico.',
        { days: 14 }
      ),
      days: 14,
      metadata: { days: 14 }
    });
    const expiredSubscription = (expiredExtension.body as {
      subscription: {
        status: string;
        currentPeriodEndsAt: string;
        daysRemaining: number;
      };
    }).subscription;
    assert.equal(expiredSubscription.status, 'PAST_DUE');
    assert.equal(expiredSubscription.daysRemaining, 0);
    assert.equal(
      new Date(expiredSubscription.currentPeriodEndsAt).getTime()
        - expiredOriginal.getTime(),
      14 * 86_400_000
    );

    const projectionIds = await repository.withTenant(otherTenantId, async (client) => {
      const subscriptionRow = await client.query<{ id: string }>(
        `UPDATE subscriptions SET billing_authority='ALGOBACK'
          WHERE tenant_id=$1 RETURNING id`,
        [otherTenantId]
      );
      const tenantLink = await client.query<{ id: string }>(
        `INSERT INTO algoback_tenant_links
           (tenant_id,algoback_tenant_id,external_reference,provisioning_status)
         VALUES($1,$2,$3,'LINKED') RETURNING id`,
        [otherTenantId, Date.now(), randomUUID()]
      );
      const subscriptionLink = await client.query<{ id: string }>(
        `INSERT INTO algoback_subscription_links
           (tenant_id,tenant_link_id,subscription_id,algoback_subscription_id,
            external_reference,provisioning_status,requested_plan,requested_cycle)
         VALUES($1,$2,$3,$4,$5,'READY','avanzado','mensual') RETURNING id`,
        [
          otherTenantId, tenantLink.rows[0].id, subscriptionRow.rows[0].id,
          Date.now() + 1, randomUUID()
        ]
      );
      const advanced = await client.query<{ id: string }>(
        "SELECT id FROM plans WHERE code='ADVANCED'"
      );
      const snapshot = await client.query<{ id: string }>(
        `INSERT INTO subscription_entitlement_snapshots(
           tenant_id,subscription_id,subscription_link_id,local_plan_id,
           external_plan_code,plan_name,currency,price_monthly,price_yearly,
           price_yearly_per_month,billing_cycle,external_status,next_billing_on,
           max_users,max_clients,max_active_loans,max_branches,max_loan_products,
           included_features,enabled_modules,catalog_fingerprint,confirmed_at
         ) VALUES(
           $1,$2,$3,$4,'avanzado','Avanzado','USD',39,390,32.5,
           'mensual','activa',CURRENT_DATE+30,20,15000,15000,12,40,
           ARRAY['Proyección externa'],
           ARRAY['collections','portfolio','cash','accounting','employees','payroll'],
           repeat('a',64),CURRENT_TIMESTAMP
         ) RETURNING id`,
        [otherTenantId, subscriptionRow.rows[0].id, subscriptionLink.rows[0].id, advanced.rows[0].id]
      );
      return {
        snapshotId: snapshot.rows[0].id,
        subscriptionLinkId: subscriptionLink.rows[0].id,
        tenantLinkId: tenantLink.rows[0].id,
        subscriptionId: subscriptionRow.rows[0].id,
        localPlanId: advanced.rows[0].id
      };
    });

    const projected = await service.getTenantSubscription(
      otherTenantId, principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(projected.subscription?.entitlementState, 'AVAILABLE');
    assert.deepEqual(projected.subscription?.plan, {
      code: 'avanzado', name: 'Avanzado', priceMonthly: 39, priceYearly: 390,
      currency: 'USD', maxUsers: 20, maxActiveLoans: 15000,
      maxClients: 15000, maxBranches: 12, maxLoanProducts: 40,
      includedModules: ['collections','portfolio','cash','accounting','employees','payroll']
    });
    const projectedOverview = await service.getTenantOverview(
      otherTenantId, principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(projectedOverview.usage.entitlementState, 'AVAILABLE');
    assert.equal(projectedOverview.usage.users.limit, 20);
    assert.equal(projectedOverview.usage.activeLoans.limit, 15000);

    const expiredSnapshotId = await repository.withTenant(otherTenantId, async (client) => {
      await client.query('DELETE FROM subscription_entitlement_snapshots WHERE id=$1', [projectionIds.snapshotId]);
      const expired = await client.query<{ id: string }>(
        `INSERT INTO subscription_entitlement_snapshots(
           tenant_id,subscription_id,subscription_link_id,local_plan_id,
           external_plan_code,plan_name,currency,price_monthly,price_yearly,
           price_yearly_per_month,billing_cycle,external_status,next_billing_on,
           max_users,max_clients,max_active_loans,max_branches,max_loan_products,
           included_features,enabled_modules,catalog_fingerprint,confirmed_at
         ) VALUES(
           $1,$2,$3,$4,'avanzado','Avanzado','USD',39,390,32.5,
           'mensual','activa',CURRENT_DATE+30,20,15000,15000,12,40,
           ARRAY['Proyección externa'],
           ARRAY['collections','portfolio','cash','accounting','employees','payroll'],
           repeat('b',64),CURRENT_TIMESTAMP-interval '8 days'
         ) RETURNING id`,
        [otherTenantId, projectionIds.subscriptionId,
          projectionIds.subscriptionLinkId, projectionIds.localPlanId]
      );
      return expired.rows[0].id;
    });
    const unavailable = await service.getTenantSubscription(
      otherTenantId, principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(unavailable.subscription?.entitlementState, 'ENTITLEMENT_UNAVAILABLE');
    assert.equal(unavailable.subscription?.plan, null);
    const unavailableOverview = await service.getTenantOverview(
      otherTenantId, principal(),
      { requestId: randomUUID(), ipAddress: null, userAgent: null }
    );
    assert.equal(unavailableOverview.usage.entitlementState, 'ENTITLEMENT_UNAVAILABLE');
    assert.equal(unavailableOverview.usage.users.limit, null);
    assert.equal(unavailableOverview.usage.activeLoans.limit, null);

    await repository.withTenant(otherTenantId, async (client) => {
      await client.query('DELETE FROM subscription_entitlement_snapshots WHERE id=$1', [expiredSnapshotId]);
      await client.query('DELETE FROM algoback_subscription_links WHERE id=$1', [projectionIds.subscriptionLinkId]);
      await client.query('DELETE FROM algoback_tenant_links WHERE id=$1', [projectionIds.tenantLinkId]);
    });

    await setup.query('BEGIN');
    await tenantContext(setup, tenantId);
    const isolated = await setup.query(
      `SELECT 'trial' AS source,id FROM subscription_trial_periods WHERE tenant_id=$1
       UNION ALL
       SELECT 'idempotency' AS source,tenant_id AS id
       FROM internal_platform_idempotency WHERE tenant_id=$1`,
      [otherTenantId]
    );
    await setup.query('ROLLBACK');
    assert.equal(isolated.rowCount, 0, 'RLS impide leer trial de otro tenant.');

    const audit = await setup.query<{ actions: number; failures: number }>(
      `SELECT count(DISTINCT action)::int AS actions,
              count(*) FILTER (WHERE outcome='FAILURE')::int AS failures
       FROM internal_platform_audit_log WHERE tenant_id=$1`,
      [tenantId]
    );
    assert.ok(audit.rows[0].actions >= 7);
    assert.ok(audit.rows[0].failures >= 2);
  } finally {
    for (const id of [tenantId, otherTenantId]) {
      await purgeTenant(setup, id).catch(() => undefined);
    }
    setup.release();
    await pool.end();
    await closeDatabase();
  }
});
