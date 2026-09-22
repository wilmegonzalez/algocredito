import { createHash } from 'node:crypto';
import type { AlgoBackResponse } from './algoback.schemas.js';
import type { ExternalPlanCode } from './algoback-catalog.types.js';
import type { ModuleKey } from '../plan-limits.service.js';
import { AlgoBackError } from './algoback.errors.js';
import { EXTERNAL_PLAN_CODES, MODULES_BY_EXTERNAL_PLAN } from '../plan-catalog.contract.js';

type RemotePlan = AlgoBackResponse<'GET_PLANS'>['data'][number];

const ORDER: readonly ExternalPlanCode[] = EXTERNAL_PLAN_CODES;

/** Autorización técnica. `incluye` permanece exclusivamente visual. */
export function modulesFromCatalog(plans: readonly RemotePlan[]): Map<ExternalPlanCode, ModuleKey[]> {
  return new Map(plans.map(plan => [
    plan.plan,
    [...(plan.modulos ?? MODULES_BY_EXTERNAL_PLAN[plan.plan])] as ModuleKey[]
  ]));
}

export function normalizeCatalog(plans: readonly RemotePlan[]) {
  const codes = plans.map(plan => plan.plan);
  if (plans.length !== ORDER.length || new Set(codes).size !== ORDER.length
      || ORDER.some(code => !codes.includes(code))) {
    throw new AlgoBackError('INVALID_RESPONSE', 'ALGOBACK_CATALOG_INCOMPLETE');
  }
  const modules = modulesFromCatalog(plans);
  const normalized = [...plans]
    .sort((left, right) => ORDER.indexOf(left.plan) - ORDER.indexOf(right.plan))
    .map(plan => ({
      externalPlanCode: plan.plan,
      name: plan.nombre.trim(),
      currency: plan.moneda,
      priceMonthly: plan.precio_mensual,
      priceYearly: plan.precio_anual,
      priceYearlyPerMonth: plan.precio_anual_por_mes,
      maxUsers: plan.limites.usuarios,
      maxClients: plan.limites.clientes,
      maxActiveLoans: plan.limites.prestamos_activos,
      maxBranches: plan.limites.sucursales,
      maxLoanProducts: plan.limites.productos,
      includedFeatures: plan.incluye.map(feature => feature.trim()),
      enabledModules: modules.get(plan.plan) ?? []
    }));
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  return { plans: normalized, fingerprint };
}
