import { z } from 'zod';
import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { OPTIONAL_MODULE_KEYS, type ModuleKey } from './plan-limits.service.js';
import { lockSimulationSubscription, readSimulationPlan } from './dev-subscription.repository.js';
import {
  COMMERCIAL_PLAN_CODES,
  DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN,
  PLAN_EXTERNAL_MAPPING,
  type CommercialPlanCode
} from './plan-catalog.contract.js';

// Explicit coverage: adding a controlled module requires a decision for every plan.
export const DEV_MODULE_MATRIX: Record<CommercialPlanCode, Record<ModuleKey, boolean>> =
  Object.fromEntries(COMMERCIAL_PLAN_CODES.map(plan => {
    const enabled = DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN[PLAN_EXTERNAL_MAPPING[plan]];
    return [plan, Object.fromEntries(OPTIONAL_MODULE_KEYS.map(key => [key, enabled.includes(key)]))];
  })) as Record<CommercialPlanCode, Record<ModuleKey, boolean>>;
export const DEV_PLAN_MAPPING = PLAN_EXTERNAL_MAPPING;
const count = z.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(10_000_000);
export const simulationSchema = z.object({
  plan: z.enum(COMMERCIAL_PLAN_CODES),
  cycle: z.enum(['MONTHLY', 'YEARLY']),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'CANCELLED', 'PAST_DUE']),
  usage: z.object({ users: count, clients: count, loans: count, branches: count, loanProducts: count }).strict()
}).strict();
type Input = z.infer<typeof simulationSchema>;
export interface DevSimulation extends Input {
  expiresAt: number;
  planId: string;
  name: string;
  priceMonthly: number;
  priceYearly: number | null;
  currency: string;
  features: string[];
  limits: { users: number | null; clients: number | null; loans: number | null; branches: number | null; loanProducts: number | null };
  modules: ModuleKey[];
}
const simulations = new Map<string, DevSimulation>();
export function simulatorEnabled(): boolean {
  return config.DEV_SUBSCRIPTION_SIMULATOR && ['development', 'test'].includes(config.NODE_ENV)
    && config.SUBSCRIPTION_BILLING_AUTHORITY === 'LOCAL' && config.BILLING_PROVIDER === 'NONE'
    && config.DEPLOYMENT.subscriptionsEnabled;
}
export function devSimulation(tenantId: string): DevSimulation | null {
  if (!simulatorEnabled()) return null;
  const value = simulations.get(tenantId);
  if (value && value.expiresAt > Date.now()) return value;
  simulations.delete(tenantId);
  return null;
}
export function requireSimulator(): void {
  if (!simulatorEnabled()) throw Object.assign(new Error('Simulador de desarrollo deshabilitado.'), { status: 404, code: 'DEV_SIMULATOR_DISABLED' });
}
export function clearSimulation(tenantId: string): void {
  requireSimulator();
  simulations.delete(tenantId);
}
export async function resetSimulation(client: PoolClient, tenantId: string): Promise<void> {
  requireSimulator();
  await lockSimulationSubscription(client, tenantId);
  clearSimulation(tenantId);
}
export function devFeatureAllowed(plan: string, feature: string): boolean {
  if (!Object.hasOwn(DEV_MODULE_MATRIX, plan)) return false;
  const matrix = DEV_MODULE_MATRIX[plan as CommercialPlanCode];
  return Object.hasOwn(matrix, feature) && matrix[feature as ModuleKey] === true;
}
export async function selectSimulation(client: PoolClient, tenantId: string, input: Input): Promise<void> {
  requireSimulator();
  const data = simulationSchema.parse(input);
  // Serialize selection with existing resource-creation locks; no financial writes.
  const subscription = await lockSimulationSubscription(client, tenantId);
  if (!subscription || subscription.billing_authority === 'ALGOBACK') {
    throw Object.assign(new Error('Esta suscripción no admite simulación local.'), { status: 409 });
  }
  const plan = await readSimulationPlan(client, data.plan);
  if (!plan || OPTIONAL_MODULE_KEYS.some(key => !Object.hasOwn(DEV_MODULE_MATRIX[data.plan]!, key)
      || plan.included_modules.includes(key) !== devFeatureAllowed(data.plan, key))
      || plan.included_modules.some((key: string) => !OPTIONAL_MODULE_KEYS.includes(key as ModuleKey))) {
    throw Object.assign(new Error('La matriz DEV no coincide con el catálogo local; revisar definición de módulos.'), { status: 409 });
  }
  const limit = (v: unknown): number | null => v === null ? null : z.number().refine(Number.isInteger, 'Expected integer, received float').nonnegative().parse(Number(v));
  simulations.set(tenantId, { ...data, expiresAt: Date.now() + 8 * 60 * 60 * 1000,
    planId: plan.id, name: plan.name,
    priceMonthly: Number(plan.price_monthly), priceYearly: plan.price_yearly === null ? null : Number(plan.price_yearly), currency: plan.currency, features: plan.features,
    limits: { users: limit(plan.max_users), clients: limit(plan.max_clients), loans: limit(plan.max_active_loans), branches: limit(plan.max_branches), loanProducts: limit(plan.max_loan_products) },
    modules: OPTIONAL_MODULE_KEYS.filter(key => devFeatureAllowed(data.plan, key)) });
}
