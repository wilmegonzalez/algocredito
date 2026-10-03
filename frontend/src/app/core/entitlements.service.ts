import { Injectable, computed, signal } from '@angular/core';
import type { Session } from '../shared/models/auth-session.models';
import {
  FEATURE_KEYS, LIMIT_KEYS, OPTIONAL_FEATURE_KEYS, isFeatureKey, isLimitKey,
  type EffectiveEntitlements, type FeatureKey, type LimitKey
} from '../shared/models/entitlements.contract';
import type { ModuleWriteState } from './plan-modules';

/** UX only: consumes server decisions, never derives access from price or plan names. */
@Injectable({ providedIn: 'root' })
export class EntitlementsService {
  private readonly readSession = signal<() => Session | null>(() => null);
  /** SessionService binds its existing in-memory signal; credentials stay there. */
  connect(reader: () => Session | null): void { this.readSession.set(reader); }
  readonly effective = computed<EffectiveEntitlements | null>(() => {
    const session = this.readSession()();
    if (!session) return null;
    if (session.deployment?.subscriptionsEnabled === false) {
      return { version: 1, source: 'ON_PREMISES', planCode: null, status: null,
        features: Object.fromEntries(FEATURE_KEYS.map(key => [key, true])) as Record<FeatureKey, boolean>,
        limits: { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null },
        scope: 'PLAN', canWrite: true, readOnlyReason: null, freshness: 'NOT_APPLICABLE', confirmedAt: null };
    }
    const subscription = session.subscription;
    if (!subscription) return null;
    const canonical = subscription.entitlements;
    if (canonical !== undefined) {
      // Partial/unknown contracts do not fall back to an older, more permissive view.
      if (canonical?.version !== 1 || !canonical.features || !canonical.limits
        || !FEATURE_KEYS.every(key => typeof canonical.features[key] === 'boolean')
        || !LIMIT_KEYS.every(key => Object.hasOwn(canonical.limits, key)
          && (canonical.limits[key] === null || (Number.isSafeInteger(canonical.limits[key]) && Number(canonical.limits[key]) >= 0)))) return null;
      return { ...canonical, canWrite: canonical.canWrite === true && subscription.canWrite === true };
    }
    // Incremental compatibility: these are server-projected restrictions, not a local plan catalog.
    const restrictions = subscription.planRestrictions;
    const features = Object.fromEntries(OPTIONAL_FEATURE_KEYS.map(key => [key,
      restrictions?.active === true && !restrictions.blockedModules.includes(key)]));
    const limit = (value: number | null | undefined) => value === null ? null
      : Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : 0;
    const limits = { users: limit(restrictions?.limits.users), clients: limit(restrictions?.limits.clients),
      activeLoans: limit(restrictions?.limits.loans), branches: limit(restrictions?.limits.branches),
      loanProducts: limit(restrictions?.limits.loanProducts) };
    return { version: 1, source: 'LEGACY_BACKEND_PROJECTION', planCode: subscription.planCode,
      status: subscription.status,
      features: { ...features, reporting: true, mobile: true,
        multi_branch: limits.branches === null || limits.branches > 1 } as Record<FeatureKey, boolean>,
      limits, scope: restrictions?.scope ?? 'PLAN', canWrite: subscription.canWrite === true,
      readOnlyReason: subscription.readOnlyReason, freshness: 'NOT_APPLICABLE', confirmedAt: null };
  });

  has(feature: string): boolean {
    return isFeatureKey(feature) && this.effective()?.features[feature] === true;
  }
  limit(resource: LimitKey): number | null {
    if (!isLimitKey(resource)) return 0;
    const value = this.effective()?.limits[resource];
    return value === undefined ? 0 : value;
  }
  canWrite(): boolean { return this.effective()?.canWrite === true; }
  writeState(feature: string): ModuleWriteState {
    if (!this.readSession()()) return 'LOADING';
    const effective = this.effective();
    if (!effective || effective.readOnlyReason === 'ENTITLEMENT_UNAVAILABLE') return 'ENTITLEMENT_UNAVAILABLE';
    return this.has(feature) && this.canWrite() ? 'ALLOWED' : 'READ_ONLY';
  }
}
