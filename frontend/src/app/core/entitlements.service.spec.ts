import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { EntitlementsService } from './entitlements.service';
import { FEATURE_KEYS, type EffectiveEntitlements, type FeatureKey } from '../shared/models/entitlements.contract';
import type { Session } from '../shared/models/auth-session.models';

const full: EffectiveEntitlements = {
  version: 1, source: 'ALGOBACK_SUBSCRIPTION', planCode: 'INTERNAL_FULL', status: 'ACTIVE',
  features: Object.fromEntries(FEATURE_KEYS.map(key => [key, true])) as Record<FeatureKey, boolean>,
  limits: { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null },
  scope: 'PLAN', canWrite: true, readOnlyReason: null, freshness: 'FRESH', confirmedAt: '2026-10-03'
};
function session(entitlements: EffectiveEntitlements): Session {
  return { deployment: { subscriptionsEnabled: true }, subscription: {
    planCode: entitlements.planCode, priceMonthly: 0, status: entitlements.status,
    canWrite: entitlements.canWrite, entitlements
  } } as Session;
}

describe('EntitlementsService', () => {
  const state = signal<Session | null>(null);
  let store: EntitlementsService;
  beforeEach(() => { state.set(null); store = TestBed.inject(EntitlementsService); store.connect(state); });

  it('cero dólares funciona por resultado backend, sin comparar el plan', () => {
    state.set(session(full));
    expect(store.canWrite()).toBeTrue();
    for (const key of FEATURE_KEYS) expect(store.has(key)).withContext(key).toBeTrue();
    expect(store.limit('users')).toBeNull();
    expect(store.limit('activeLoans')).toBeNull();
    state.set(session({ ...full, planCode: 'nombre-que-no-participa-en-UX' }));
    expect(store.canWrite()).toBeTrue();
  });

  it('feature excluida y revocación deshabilitan UX sin recalcular reglas', () => {
    state.set(session({ ...full, features: { ...full.features, payroll: false } }));
    expect(store.has('payroll')).toBeFalse();
    expect(store.writeState('payroll')).toBe('READ_ONLY');
    state.set(session({ ...full, canWrite: false, readOnlyReason: 'SUBSCRIPTION_INACTIVE' }));
    expect(store.writeState('accounting')).toBe('READ_ONLY');
    expect(store.has('accounting')).toBeTrue();
  });

  it('claves desconocidas y proyección parcial fallan cerradas', () => {
    expect(store.writeState('accounting')).toBe('LOADING');
    state.set(session(full));
    expect(store.has('PREMIUM')).toBeFalse();
    expect(store.has('__proto__')).toBeFalse();
    expect(store.limit('unknown' as never)).toBe(0);
    state.set(session({ ...full, features: {} as EffectiveEntitlements['features'] }));
    expect(store.writeState('accounting')).toBe('ENTITLEMENT_UNAVAILABLE');
    expect(store.canWrite()).toBeFalse();
    expect(store.limit('users')).toBe(0);
  });

  it('gracia usa exclusivamente el canWrite decidido por backend', () => {
    state.set(session({ ...full, status: 'GRACE_PERIOD', source: 'LOCAL_LEGACY', planCode: 'ADVANCED' }));
    expect(store.canWrite()).toBeTrue();
  });
});
