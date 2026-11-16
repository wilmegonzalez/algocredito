// Generated from backend/src/shared/entitlements.contract.ts; do not edit.
/** Canonical technical contract. No prices or commercial plan matrices. */
export const OPTIONAL_FEATURE_CATALOG = {
  accounting: { label: 'Contabilidad', api: '^/accounting(/|$)', routes: ['/contabilidad'] },
  payroll: { label: 'Nómina', api: '^/payroll(/|$)', routes: ['/nomina'] },
  employees: { label: 'Empleados', api: '^/employees(/|$)', routes: ['/empleados'] },
  collections: {
    label: 'Mora y cobranza',
    api: '^/(collections|collection-goals)(/|$)|^/loans/[^/]+/collections(/|$)',
    routes: ['/cobranza', '/condonaciones', '/metas-cobro']
  },
  portfolio: {
    label: 'Gestión de cartera',
    api: '^/(portfolio-management|portfolio-transfers|portfolio-officer-history|portfolio-rates)(/|$)',
    routes: ['/gestion-cartera']
  },
  cash: { label: 'Caja y conciliación', api: '^/(cash|reconciliation)(/|$)', routes: ['/caja'] }
} as const;
export type OptionalFeatureKey = keyof typeof OPTIONAL_FEATURE_CATALOG;
export const OPTIONAL_FEATURE_KEYS = Object.keys(OPTIONAL_FEATURE_CATALOG) as OptionalFeatureKey[];
/** reporting/mobile are existing core capabilities; multi_branch is derived capacity. */
export const FEATURE_KEYS = [...OPTIONAL_FEATURE_KEYS, 'reporting', 'mobile', 'multi_branch'] as const;
export type FeatureKey = typeof FEATURE_KEYS[number];
export const LIMIT_KEYS = ['users', 'clients', 'activeLoans', 'branches', 'loanProducts'] as const;
export type LimitKey = typeof LIMIT_KEYS[number];
export type EntitlementLimits = Readonly<Record<LimitKey, number | null>>;
export type EntitlementSource = 'ALGOBACK_SUBSCRIPTION' | 'REGISTRATION_TRIAL' | 'LOCAL_LEGACY'
  | 'DEVELOPMENT_SIMULATION' | 'ON_PREMISES' | 'UNAVAILABLE' | 'LEGACY_BACKEND_PROJECTION';
export interface EffectiveEntitlements {
  version: 1;
  source: EntitlementSource;
  planCode: string | null;
  status: string | null;
  features: Readonly<Record<FeatureKey, boolean>>;
  limits: EntitlementLimits;
  scope: 'TRIAL' | 'PLAN';
  canWrite: boolean;
  readOnlyReason: 'TRIAL_EXPIRED' | 'PERIOD_EXPIRED' | 'SUBSCRIPTION_INACTIVE'
    | 'ENTITLEMENT_UNAVAILABLE' | null;
  freshness: 'FRESH' | 'STALE' | 'EXPIRED' | 'ABSENT' | 'NOT_APPLICABLE';
  confirmedAt: string | null;
}
export function isFeatureKey(key: string): key is FeatureKey {
  return FEATURE_KEYS.some(feature => feature === key);
}
export function isLimitKey(key: string): key is LimitKey {
  return LIMIT_KEYS.some(limit => limit === key);
}
/** null alone is unlimited; absent, negative and non-finite values fail closed. */
export function limitAllowsAdditional(limit: number | null | undefined, current: number): boolean {
  if (!Number.isSafeInteger(current) || current < 0) return false;
  return limit === null || (Number.isSafeInteger(limit) && Number(limit) >= 0 && current < Number(limit));
}
export function optionalFeatureForApiPath(path: string): OptionalFeatureKey | null {
  return OPTIONAL_FEATURE_KEYS.find(key => new RegExp(OPTIONAL_FEATURE_CATALOG[key].api).test(path)) ?? null;
}

/** Account licensing is independent of the customer/member resource quota.
 * Non-commercial deployments retain their existing full-access contract. */
export function includesCustomerAccounts(e: Pick<EffectiveEntitlements, 'source' | 'planCode'>): boolean {
  return e.source !== 'UNAVAILABLE' && (e.planCode === 'ENTERPRISE'
    || e.source === 'ON_PREMISES'
    || (e.source === 'ALGOBACK_SUBSCRIPTION' && e.planCode === 'INTERNAL_FULL'));
}
