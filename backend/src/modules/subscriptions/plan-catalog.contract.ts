import type { ModuleKey } from './plan-limits.service.js';

export const COMMERCIAL_PLAN_CODES = [
  'ESSENTIAL', 'PROFESSIONAL', 'ADVANCED', 'ENTERPRISE'
] as const;
export type CommercialPlanCode = (typeof COMMERCIAL_PLAN_CODES)[number];

export const EXTERNAL_PLAN_CODES = [
  'esencial', 'profesional', 'avanzado', 'empresarial'
] as const;
export type ExternalCommercialPlanCode = (typeof EXTERNAL_PLAN_CODES)[number];

export const PLAN_EXTERNAL_MAPPING: Readonly<Record<CommercialPlanCode, ExternalCommercialPlanCode>> = {
  ESSENTIAL: 'esencial',
  PROFESSIONAL: 'profesional',
  ADVANCED: 'avanzado',
  ENTERPRISE: 'empresarial'
};

/**
 * Módulos de cada plan externo. AlgoBack los publica en `modulos` y se exige
 * que coincidan con esta matriz; aquí sirven de referencia y al simulador de
 * desarrollo.
 */
export const MODULES_BY_EXTERNAL_PLAN: Readonly<Record<ExternalCommercialPlanCode, readonly ModuleKey[]>> = {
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
  empresarial: ['Todo lo incluido en Avanzado', 'Capacidad operativa ilimitada', 'Todos los módulos actuales']
};

export const ALGOBACK_PLAN_CONTRACT = {
  esencial: {
    name: 'Esencial', priceMonthly: 12, priceYearly: 120, priceYearlyPerMonth: 10,
    limits: { usuarios: 2, clientes: 500, prestamos_activos: 500, sucursales: 1, productos: 3 },
    modules: []
  },
  profesional: {
    name: 'Profesional', priceMonthly: 24, priceYearly: 240, priceYearlyPerMonth: 20,
    limits: { usuarios: 8, clientes: 5000, prestamos_activos: 5000, sucursales: 5, productos: 15 },
    modules: ['collections', 'portfolio', 'cash']
  },
  avanzado: {
    name: 'Avanzado', priceMonthly: 39, priceYearly: 390, priceYearlyPerMonth: 32.5,
    limits: { usuarios: 20, clientes: 15000, prestamos_activos: 15000, sucursales: 12, productos: 40 },
    modules: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
  },
  empresarial: {
    name: 'Empresarial', priceMonthly: 69, priceYearly: 690, priceYearlyPerMonth: 57.5,
    limits: { usuarios: null, clientes: null, prestamos_activos: null, sucursales: null, productos: null },
    modules: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
  }
} as const satisfies Readonly<Record<ExternalCommercialPlanCode, {
  name: string;
  priceMonthly: number;
  priceYearly: number;
  priceYearlyPerMonth: number;
  limits: Readonly<Record<'usuarios'|'clientes'|'prestamos_activos'|'sucursales'|'productos', number|null>>;
  modules: readonly ModuleKey[];
}>>;
