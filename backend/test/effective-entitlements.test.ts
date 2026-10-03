import assert from 'node:assert/strict';
import test from 'node:test';
import { FEATURE_KEYS, OPTIONAL_FEATURE_KEYS, limitAllowsAdditional, optionalFeatureForApiPath } from '../src/shared/entitlements.contract.js';
import {
  assertFeature, assertLimit, canUseFeature, evaluateEntitlementLimit,
  resolveEffectiveEntitlements, unavailableEntitlements
} from '../src/modules/subscriptions/effective-entitlements.policy.js';
import { evaluateLoanCreationLimit } from '../src/modules/loans/loan-limit.service.js';

const base = {
  source: 'LOCAL_LEGACY' as const, planCode: 'ADVANCED', status: 'ACTIVE',
  includedModules: ['accounting', 'payroll'],
  limits: { users: 20, clients: 15000, activeLoans: 15000, branches: 12, loanProducts: 40 },
  scope: 'PLAN' as const, canWrite: true, readOnlyReason: null
};

test('feature incluida permite escritura; una excluida y una desconocida no', () => {
  const effective = resolveEffectiveEntitlements(base);
  assert.equal(canUseFeature(effective, 'accounting'), true);
  assert.doesNotThrow(() => assertFeature(effective, 'accounting'));
  for (const key of ['cash', 'PREMIUM', 'toString', '__proto__']) {
    assert.equal(canUseFeature(effective, key), false);
    assert.throws(() => assertFeature(effective, key), { code: 'MODULE_NOT_IN_PLAN' });
  }
});

test('cupos: debajo, alcanzado, ilimitado y dato desconocido', () => {
  const effective = resolveEffectiveEntitlements(base);
  assert.doesNotThrow(() => assertLimit(effective, 'users', 19));
  assert.throws(() => assertLimit(effective, 'users', 20), { code: 'ENTITLEMENT_LIMIT_REACHED' });
  assert.equal(evaluateEntitlementLimit(effective, 'users', 20).allowed, false);
  for (const limit of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(limitAllowsAdditional(limit, 0), false);
  }
  assert.equal(limitAllowsAdditional(null, 999999), true);
  assert.equal(limitAllowsAdditional(null, Number.NaN), false);
});

test('INTERNAL_FULL hereda nueve capabilities y cinco cupos sin bypass de features', () => {
  const limits = { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null };
  const effective = resolveEffectiveEntitlements({ ...base, source: 'ALGOBACK_SUBSCRIPTION',
    planCode: 'INTERNAL_FULL', includedModules: OPTIONAL_FEATURE_KEYS, limits });
  for (const feature of FEATURE_KEYS) assert.doesNotThrow(() => assertFeature(effective, feature));
  for (const resource of ['users', 'clients', 'activeLoans', 'branches', 'loanProducts'] as const) {
    assert.doesNotThrow(() => assertLimit(effective, resource, 100000));
  }
  const restricted = resolveEffectiveEntitlements({ ...base, source: 'ALGOBACK_SUBSCRIPTION', planCode: 'INTERNAL_FULL' });
  assert.equal(canUseFeature(restricted, 'cash'), false, 'el nombre del plan no concede un módulo ausente');
  assert.equal(resolveEffectiveEntitlements({ ...base, planCode: 'INTERNAL_FULL' }).canWrite, false);
  // Regression: null must reach loan enforcement without ?? 0.
  assert.equal(evaluateLoanCreationLimit({ subscriptionStatus: 'ACTIVE', activeLoans: 50000,
    trialLoanLimit: 5, maxActiveLoans: effective.limits.activeLoans }).allowed, true);
});

test('estado de solo consulta y confirmación vencida no permiten mutaciones', () => {
  for (const status of ['SUSPENDED', 'CANCELLED', 'EXPIRED', 'PAST_DUE']) {
    const effective = resolveEffectiveEntitlements({ ...base, status, canWrite: false, readOnlyReason: 'SUBSCRIPTION_INACTIVE' });
    assert.equal(canUseFeature(effective, 'accounting'), true, 'inclusión y autorización de escritura son distintas');
    assert.throws(() => assertFeature(effective, 'accounting'), { code: 'SUBSCRIPTION_READ_ONLY' });
    assert.throws(() => assertLimit(effective, 'users', 0), { code: 'SUBSCRIPTION_READ_ONLY' });
  }
  assert.throws(() => assertFeature(unavailableEntitlements(), 'accounting'), { code: 'ALGOBACK_ENTITLEMENT_UNAVAILABLE' });
});

test('código desconocido, módulo desconocido y cupo ausente fallan cerrados', () => {
  const variants = [
    { ...base, planCode: 'UNKNOWN' },
    { ...base, includedModules: ['accounting', 'UNKNOWN'] },
    { ...base, limits: {} as typeof base.limits }
  ];
  for (const variant of variants) {
    const effective = resolveEffectiveEntitlements(variant);
    assert.equal(effective.source, 'UNAVAILABLE');
    assert.equal(effective.canWrite, false);
    assert.ok(FEATURE_KEYS.every(key => !canUseFeature(effective, key)));
    assert.equal(effective.limits.users, 0);
  }
});

test('catálogo de fronteras mantiene reportes y workouts en el núcleo', () => {
  assert.equal(optionalFeatureForApiPath('/portfolio-aging'), null);
  assert.equal(optionalFeatureForApiPath('/reports'), null);
  assert.equal(optionalFeatureForApiPath('/workouts'), null);
  assert.equal(optionalFeatureForApiPath('/portfolio-rates'), 'portfolio');
  assert.equal(optionalFeatureForApiPath('/loans/id/collections/late-fee-waivers'), 'collections');
});
