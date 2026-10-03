import { createHash } from 'node:crypto';
import type { AlgoBackResponse } from './algoback.schemas.js';
import type { ExternalPlanCode } from './algoback-catalog.types.js';
import type { ModuleKey } from '../plan-limits.service.js';
import { AlgoBackError } from './algoback.errors.js';
import { EXTERNAL_PLAN_CODES, EXTERNAL_SUBSCRIPTION_PLAN_CODES, INTERNAL_FULL_PLAN, INCLUDED_FEATURES_BY_EXTERNAL_PLAN } from '../plan-catalog.contract.js';

/**
 * Un plan tal como lo publica AlgoBack en GET /api/w/planes (ya validado).
 * Solo se leen los campos canónicos: codigo, nombre, moneda, precios, limites
 * y modulos. Los alias de compatibilidad (plan, precio_mensual,
 * precio_anual_por_mes, incluye) se validan en el schema y aquí se ignoran.
 */
export type RemotePlan = AlgoBackResponse<'GET_PLANS'>['data'][number];

/**
 * El mismo plan en el modelo interno de AlgoCrédito. Estos nombres son de
 * AlgoCrédito: AlgoBack no los devuelve ni tiene que hacerlo.
 */
export interface InternalCatalogPlan {
  plan: ExternalPlanCode;
  nombre: string;
  moneda: 'USD';
  precio_mensual: number;
  precio_anual: number;
  precio_anual_por_mes: number;
  limites: {
    usuarios: number | null;
    clientes: number | null;
    prestamos_activos: number | null;
    sucursales: number | null;
    productos: number | null;
  };
  /** Texto visual de AlgoCrédito por código de plan; nunca autoriza. */
  incluye: readonly string[];
  /** Autorización técnica, tal como la confirma AlgoBack. */
  modulos: readonly ModuleKey[];
}

const ORDER: readonly ExternalPlanCode[] = EXTERNAL_SUBSCRIPTION_PLAN_CODES;

export function toInternalPlan(remote: RemotePlan): InternalCatalogPlan {
  return {
    plan: remote.codigo,
    nombre: remote.nombre,
    moneda: remote.moneda,
    precio_mensual: remote.precios.mensual,
    precio_anual: remote.precios.anual,
    precio_anual_por_mes: remote.precios.equivalente_mensual_anual,
    limites: {
      usuarios: remote.limites.users,
      clientes: remote.limites.clients,
      prestamos_activos: remote.limites.activeLoans,
      sucursales: remote.limites.branches,
      productos: remote.limites.loanProducts
    },
    incluye: remote.codigo === INTERNAL_FULL_PLAN.externalCode
      ? INCLUDED_FEATURES_BY_EXTERNAL_PLAN.empresarial : INCLUDED_FEATURES_BY_EXTERNAL_PLAN[remote.codigo],
    modulos: [...remote.modulos] as ModuleKey[]
  };
}

export function normalizeCatalog(remotePlans: readonly RemotePlan[]) {
  const plans = remotePlans.map(toInternalPlan);
  const codes = plans.map(plan => plan.plan);
  if (plans.length < EXTERNAL_PLAN_CODES.length || plans.length > ORDER.length
      || new Set(codes).size !== plans.length
      || codes.some(code => !ORDER.includes(code))
      || EXTERNAL_PLAN_CODES.some(code => !codes.includes(code))) {
    throw new AlgoBackError('INVALID_RESPONSE', 'ALGOBACK_CATALOG_INCOMPLETE');
  }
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
      enabledModules: [...plan.modulos]
    }));
  const fingerprint = createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
  return { plans: normalized, fingerprint };
}
