import assert from 'node:assert/strict';
import test from 'node:test';
import {
  refreshSubscriptionAccess,
  subscriptionCanWrite
} from '../src/modules/subscriptions/subscription-policy.service.js';
import { AlgoBackEntitlementError } from '../src/modules/subscriptions/algoback/algoback-catalog.service.js';
import type { PoolClient } from 'pg';
import { googleSubscriptionStatus } from '../src/modules/subscriptions/subscription-store-verifier.js';
import { appleStatus } from '../src/modules/subscriptions/subscription-webhooks.service.js';

const now = new Date('2026-07-25T12:00:00.000Z');

test('la prueba permite escritura solamente antes de la fecha exacta de vencimiento', () => {
  assert.equal(subscriptionCanWrite('TRIALING', '2026-07-25T12:00:01.000Z', null, 0, now), true);
  assert.equal(subscriptionCanWrite('TRIALING', '2026-07-25T12:00:00.000Z', null, 0, now), false);
  assert.equal(subscriptionCanWrite('TRIALING', '2026-07-25T11:59:59.000Z', null, 0, now), false);
});

test('un plan activo respeta el final del período y admite activación manual sin fecha', () => {
  assert.equal(subscriptionCanWrite('ACTIVE', null, null, 2490, now), true);
  assert.equal(subscriptionCanWrite('ACTIVE', null, '2026-08-25T12:00:00.000Z', 2490, now), true);
  assert.equal(subscriptionCanWrite('ACTIVE', null, '2026-07-25T12:00:00.000Z', 2490, now), false);
  assert.equal(subscriptionCanWrite('ACTIVE', null, null, 0, now), false);
});

test('los estados vencido y cancelado son siempre de solo lectura', () => {
  assert.equal(subscriptionCanWrite('PAST_DUE', null, null, 2490, now), false);
  assert.equal(subscriptionCanWrite('CANCELED', null, null, 2490, now), false);
  assert.equal(subscriptionCanWrite('SUSPENDED', null, null, 2490, now), false);
  assert.equal(subscriptionCanWrite('EXPIRED', null, null, 2490, now), false);
});

test('grace period conserva acceso hasta su fecha final', () => {
  assert.equal(
    subscriptionCanWrite(
      'GRACE_PERIOD', null, '2026-07-26T12:00:00.000Z', 2490, now
    ),
    true
  );
});

function accessClient(
  billingAuthority: 'ALGOBACK' | 'LOCAL_LEGACY',
  options: { status?: string; contracted?: boolean } = {}
): PoolClient {
  return {
    query: async (sql: string) => {
      if (sql.includes('UPDATE subscriptions')) return { rows: [], rowCount: 0 };
      if (sql.includes('FROM subscription_entitlement_snapshots entitlement')) {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM algoback_subscription_links')) {
        return { rowCount: 1, rows: [{ contracted: options.contracted ?? false }] };
      }
      return {
        rowCount: 1,
        rows: [{
          status: options.status ?? 'ACTIVE', billingAuthority,
          trialStartsAt: now.toISOString(), trialEndsAt: null,
          currentPeriodEndsAt: null, planCode: 'LOCAL_HISTORY', planName: 'Local histórico',
          priceMonthly: 999, priceYearly: 9990, currency: 'USD',
          trialLoanUsage: { used: 0, limit: 5, remaining: 5 }, canWrite: true,
          readOnlyReason: null, daysRemaining: 0, minimumPaidPlan: null,
          trialClientLimit: 5, trialBranchLimit: 1, trialUserLimit: 1,
          planClientLimit: 999, planBranchLimit: 99, planUserLimit: 99,
          planLoanLimit: 999, planLoanProductLimit: 99,
          includedModules: ['accounting'], features: ['Texto local'],
          resourceUsage: { loans: 0, clients: 0, branches: 0, users: 0, loanProducts: 0 },
          moduleUpgrades: {}
        }]
      };
    }
  } as unknown as PoolClient;
}

test('ALGOBACK sin entitlement confirmado falla cerrado sin exponer plans local', async () => {
  await assert.rejects(
    refreshSubscriptionAccess(accessClient('ALGOBACK'), '00000000-0000-4000-8000-000000000001'),
    (error: unknown) => {
      assert.ok(error instanceof AlgoBackEntitlementError);
      assert.equal(error.status, 503);
      assert.equal(error.code, 'ALGOBACK_ENTITLEMENT_UNAVAILABLE');
      const visible = JSON.stringify({ code: error.code, message: error.message });
      assert.doesNotMatch(visible, /999|LOCAL_HISTORY|accounting|Texto local/);
      return true;
    }
  );
});

test('ALGOBACK en la prueba del registro, sin nada contratado: rige la prueba y se marca PENDING', async () => {
  const access = await refreshSubscriptionAccess(
    accessClient('ALGOBACK', { status: 'TRIALING', contracted: false }),
    '00000000-0000-4000-8000-000000000003'
  );
  assert.equal(access?.billingConfirmation, 'PENDING');
  assert.equal(access?.status, 'TRIALING');
  assert.equal(access?.planRestrictions.scope, 'TRIAL');
});

test('ALGOBACK con suscripción vinculada y sin entitlement sigue fallando cerrado aunque diga TRIALING', async () => {
  await assert.rejects(
    refreshSubscriptionAccess(
      accessClient('ALGOBACK', { status: 'TRIALING', contracted: true }),
      '00000000-0000-4000-8000-000000000004'
    ),
    (error: unknown) => error instanceof AlgoBackEntitlementError
      && error.code === 'ALGOBACK_ENTITLEMENT_UNAVAILABLE'
  );
});

test('LOCAL conserva catálogo local legítimo sin consultar entitlement AlgoBack', async () => {
  const access = await refreshSubscriptionAccess(
    accessClient('LOCAL_LEGACY'),
    '00000000-0000-4000-8000-000000000002'
  );
  assert.equal(access?.priceMonthly, 999);
  assert.equal(access?.maxUsers, 99);
  assert.deepEqual(access?.includedModules, ['accounting']);
});

test('Google Play distingue activa, cancelación al período, mora y suspensión', () => {
  const future = new Date(Date.now() + 86_400_000);
  assert.deepEqual(
    googleSubscriptionStatus('SUBSCRIPTION_STATE_ACTIVE', future, true),
    { status: 'ACTIVE', cancelAtPeriodEnd: false }
  );
  assert.deepEqual(
    googleSubscriptionStatus('SUBSCRIPTION_STATE_CANCELED', future, false),
    { status: 'ACTIVE', cancelAtPeriodEnd: true }
  );
  assert.deepEqual(
    googleSubscriptionStatus('SUBSCRIPTION_STATE_IN_GRACE_PERIOD', future, true),
    { status: 'GRACE_PERIOD', cancelAtPeriodEnd: false }
  );
  assert.deepEqual(
    googleSubscriptionStatus('SUBSCRIPTION_STATE_ON_HOLD', future, false),
    { status: 'PAST_DUE', cancelAtPeriodEnd: false }
  );
  assert.deepEqual(
    googleSubscriptionStatus('SUBSCRIPTION_STATE_PAUSED', future, false),
    { status: 'SUSPENDED', cancelAtPeriodEnd: false }
  );
});

test('App Store distingue renovación, fallo de pago, gracia y expiración', () => {
  assert.equal(appleStatus('DID_RENEW'), 'ACTIVE');
  assert.equal(appleStatus('DID_FAIL_TO_RENEW'), 'PAST_DUE');
  assert.equal(appleStatus('DID_FAIL_TO_RENEW', 'GRACE_PERIOD'), 'GRACE_PERIOD');
  assert.equal(appleStatus('EXPIRED'), 'EXPIRED');
});
