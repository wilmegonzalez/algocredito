import type { ModuleKey } from '../plan-limits.service.js';
import type { ExternalSubscriptionPlanCode } from '../plan-catalog.contract.js';

export type ExternalPlanCode = ExternalSubscriptionPlanCode;

export interface CatalogPlanProjection {
  externalPlanCode: ExternalPlanCode;
  localPlanId: string;
  localPlanCode: string;
  name: string;
  currency: 'USD';
  priceMonthly: number;
  priceYearly: number;
  priceYearlyPerMonth: number;
  maxUsers: number | null;
  maxClients: number | null;
  maxActiveLoans: number | null;
  maxBranches: number | null;
  maxLoanProducts: number | null;
  includedFeatures: readonly string[];
  enabledModules: readonly ModuleKey[];
  catalogFingerprint: string;
  fetchedAt: string;
}

export type CatalogFreshness = 'FRESH' | 'STALE' | 'ABSENT';

export interface CatalogProjection {
  plans: readonly CatalogPlanProjection[];
  freshness: CatalogFreshness;
  fingerprint: string | null;
  lastSuccessAt: string | null;
}

export interface EntitlementSnapshot {
  id: string;
  tenantId: string;
  subscriptionId: string;
  subscriptionLinkId: string;
  localPlanId: string;
  localPlanCode: string;
  externalPlanCode: ExternalPlanCode;
  planName: string;
  currency: 'USD';
  priceMonthly: number;
  priceYearly: number;
  priceYearlyPerMonth: number;
  billingCycle: 'mensual' | 'anual';
  externalStatus: 'activa' | 'suspendida' | 'cancelada'
    | 'cancelada_pendiente' | 'expirada' | 'vencida';
  nextBillingOn: string | null;
  maxUsers: number | null;
  maxClients: number | null;
  maxActiveLoans: number | null;
  maxBranches: number | null;
  maxLoanProducts: number | null;
  includedFeatures: readonly string[];
  enabledModules: readonly ModuleKey[];
  catalogFingerprint: string;
  confirmedAt: string;
}
