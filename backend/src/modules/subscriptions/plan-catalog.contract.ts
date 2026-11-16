import type { ModuleKey } from './plan-limits.service.js';

export const COMMERCIAL_PLAN_CODES = [
  'ESSENTIAL', 'PROFESSIONAL', 'ADVANCED', 'ENTERPRISE'
] as const;
export type CommercialPlanCode = (typeof COMMERCIAL_PLAN_CODES)[number];

export const EXTERNAL_PLAN_CODES = [
  'esencial', 'profesional', 'avanzado', 'empresarial'
] as const;
export type ExternalCommercialPlanCode = (typeof EXTERNAL_PLAN_CODES)[number];

/** Read-only internal product: never accepted by customer purchase commands. */
export const INTERNAL_FULL_PLAN = { localCode: 'INTERNAL_FULL', externalCode: 'internal_full' } as const;
export const EXTERNAL_SUBSCRIPTION_PLAN_CODES = [...EXTERNAL_PLAN_CODES, INTERNAL_FULL_PLAN.externalCode] as const;
export type ExternalSubscriptionPlanCode = (typeof EXTERNAL_SUBSCRIPTION_PLAN_CODES)[number];
export function isCustomerSelectablePlan(code: string | null | undefined): code is ExternalCommercialPlanCode {
  return EXTERNAL_PLAN_CODES.some(plan => plan === code);
}
export function subscriptionBillingMode(code: string | null | undefined): 'INTERNAL' | 'COMMERCIAL' {
  return code === INTERNAL_FULL_PLAN.externalCode ? 'INTERNAL' : 'COMMERCIAL';
}

export const PLAN_EXTERNAL_MAPPING: Readonly<Record<CommercialPlanCode, ExternalCommercialPlanCode>> = {
  ESSENTIAL: 'esencial',
  PROFESSIONAL: 'profesional',
  ADVANCED: 'avanzado',
  ENTERPRISE: 'empresarial'
};

/**
 * Referencia de módulos por plan para el simulador de desarrollo y los tests.
 * NO es autoridad: en producción los módulos de cada plan los publica AlgoBack
 * en `modulos` (GET /api/w/planes) y se aceptan tal cual, sin compararlos con
 * esta tabla. Los módulos efectivos de una empresa salen de su entitlement
 * confirmado, nunca de aquí ni del catálogo de venta.
 */
export const DEV_REFERENCE_MODULES_BY_EXTERNAL_PLAN: Readonly<Record<ExternalCommercialPlanCode, readonly ModuleKey[]>> = {
  esencial: [],
  profesional: ['collections', 'portfolio', 'cash'],
  avanzado: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll'],
  empresarial: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
};

/**
 * Lo que la pantalla enumera de cada plan («incluye»). Es texto de
 * AlgoCrédito: GET /api/w/planes no lo publica y no se le pide. Lo pone el
 * mapper por código de plan; nunca autoriza nada (eso es `modulos`).
 */
export const INCLUDED_FEATURES_BY_EXTERNAL_PLAN: Readonly<Record<ExternalCommercialPlanCode, readonly string[]>> = {
  esencial: ['Clientes y préstamos', 'Pagos y recibos', 'Seguimiento de mora',
    'Reportes básicos', 'Aplicación móvil'],
  profesional: ['Todo lo incluido en Esencial', 'Cobranza avanzada',
    'Gestión y análisis de cartera', 'Caja y conciliación'],
  avanzado: ['Todo lo incluido en Profesional', 'Contabilidad', 'Gestión de empleados', 'Nómina'],
  empresarial: ['Todo lo incluido en Avanzado', 'Capacidad operativa ilimitada', 'Todos los módulos actuales', 'Cuentas de clientes: cuentas de ahorro ilimitadas']
};
