import {
  FEATURE_KEYS, OPTIONAL_FEATURE_KEYS, LIMIT_KEYS, isFeatureKey, isLimitKey, limitAllowsAdditional,
  type EffectiveEntitlements, type EntitlementLimits, type EntitlementSource, type FeatureKey, type LimitKey
} from '../../shared/entitlements.contract.js';
import { COMMERCIAL_PLAN_CODES, INTERNAL_FULL_PLAN } from './plan-catalog.contract.js';

export function unavailableEntitlements(): EffectiveEntitlements {
  return {
    version: 1, source: 'UNAVAILABLE', planCode: null, status: null,
    features: Object.fromEntries(FEATURE_KEYS.map(key => [key, false])) as Record<FeatureKey, boolean>,
    limits: { users: 0, clients: 0, activeLoans: 0, branches: 0, loanProducts: 0 },
    scope: 'PLAN', canWrite: false, readOnlyReason: 'ENTITLEMENT_UNAVAILABLE',
    freshness: 'ABSENT', confirmedAt: null
  };
}

/** Input is the server-selected subscription projection, never request/browser data. */
export function resolveEffectiveEntitlements(input: {
  source: EntitlementSource;
  planCode: string;
  status: string;
  includedModules: readonly string[];
  limits: EntitlementLimits;
  scope: 'TRIAL' | 'PLAN';
  canWrite: boolean;
  readOnlyReason: EffectiveEntitlements['readOnlyReason'];
  freshness?: EffectiveEntitlements['freshness'];
  confirmedAt?: string;
}): EffectiveEntitlements {
  const knownPlan = COMMERCIAL_PLAN_CODES.some(code => code === input.planCode)
    || (input.source === 'ALGOBACK_SUBSCRIPTION' && input.planCode === INTERNAL_FULL_PLAN.localCode)
    || (input.source !== 'ALGOBACK_SUBSCRIPTION' && input.planCode === 'TRIAL');
  if (!knownPlan || input.includedModules.some(key => !OPTIONAL_FEATURE_KEYS.some(feature => feature === key))
      || LIMIT_KEYS.some(key => !Object.hasOwn(input.limits, key))
      || Object.values(input.limits).some(limit => limit !== null && (!Number.isSafeInteger(limit) || Number(limit) < 0))) {
    return unavailableEntitlements();
  }
  const features = Object.fromEntries(OPTIONAL_FEATURE_KEYS.map(key => [key, input.includedModules.includes(key)]));
  return {
    version: 1, source: input.source, planCode: input.planCode, status: input.status,
    features: { ...features, reporting: true, mobile: true,
      multi_branch: input.limits.branches === null || input.limits.branches > 1 } as Record<FeatureKey, boolean>,
    limits: input.limits, scope: input.scope, canWrite: input.canWrite,
    readOnlyReason: input.readOnlyReason,
    freshness: input.freshness ?? 'NOT_APPLICABLE', confirmedAt: input.confirmedAt ?? null
  };
}

export function onPremisesEntitlements(): EffectiveEntitlements {
  return { ...unavailableEntitlements(), source: 'ON_PREMISES',
    features: Object.fromEntries(FEATURE_KEYS.map(key => [key, true])) as Record<FeatureKey, boolean>,
    limits: { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null },
    canWrite: true, readOnlyReason: null, freshness: 'NOT_APPLICABLE' };
}

export function canUseFeature(entitlements: EffectiveEntitlements, feature: string): boolean {
  return isFeatureKey(feature) && entitlements.features[feature] === true;
}
export function assertWritableEntitlements(entitlements: EffectiveEntitlements): void {
  if (entitlements.canWrite) return;
  const unavailable = entitlements.readOnlyReason === 'ENTITLEMENT_UNAVAILABLE';
  throw Object.assign(new Error(unavailable
    ? 'No hay una confirmación vigente del plan para registrar cambios.'
    : 'La suscripción está en modo de solo consulta.'), {
    status: unavailable ? 503 : 402,
    code: unavailable ? 'ALGOBACK_ENTITLEMENT_UNAVAILABLE' : 'SUBSCRIPTION_READ_ONLY'
  });
}
export function assertFeature(entitlements: EffectiveEntitlements, feature: string): void {
  assertWritableEntitlements(entitlements);
  if (canUseFeature(entitlements, feature)) return;
  throw Object.assign(new Error('La funcionalidad no está incluida en el plan.'), {
    status: 402, code: 'MODULE_NOT_IN_PLAN', module: feature
  });
}
export function evaluateEntitlementLimit(entitlements: EffectiveEntitlements, resource: LimitKey, used: number) {
  const limit = isLimitKey(resource) ? entitlements.limits[resource] : 0;
  return { allowed: limitAllowsAdditional(limit, used), limit, used, scope: entitlements.scope };
}
export function assertLimit(entitlements: EffectiveEntitlements, resource: LimitKey, used: number): void {
  assertWritableEntitlements(entitlements);
  const decision = evaluateEntitlementLimit(entitlements, resource, used);
  if (decision.allowed) return;
  throw Object.assign(new Error('Se alcanzó el límite de recursos del plan.'), {
    status: 403, code: 'ENTITLEMENT_LIMIT_REACHED', details: { resource, ...decision }
  });
}
