/** Contrato HTTP externo definitivo de GET /api/w/planes. Sin red ni secretos. */
export const ALGOBACK_PLANS_CONTRACT_FIXTURE = {
  success: true,
  data: [
    {
      plan: 'esencial', nombre: 'Esencial', precio_mensual: 12,
      precio_anual: 120, precio_anual_por_mes: 10, moneda: 'USD',
      limites: { usuarios: 2, clientes: 500, prestamos_activos: 500, sucursales: 1, productos: 3 },
      modulos: [],
      incluye: ['Clientes y préstamos', 'Pagos y recibos', 'Seguimiento de mora',
        'Reportes básicos', 'Aplicación móvil']
    },
    {
      plan: 'profesional', nombre: 'Profesional', precio_mensual: 24,
      precio_anual: 240, precio_anual_por_mes: 20, moneda: 'USD',
      limites: { usuarios: 8, clientes: 5000, prestamos_activos: 5000, sucursales: 5, productos: 15 },
      modulos: ['collections', 'portfolio', 'cash'],
      incluye: ['Todo lo incluido en Esencial', 'Cobranza avanzada',
        'Gestión y análisis de cartera', 'Caja y conciliación']
    },
    {
      plan: 'avanzado', nombre: 'Avanzado', precio_mensual: 39,
      precio_anual: 390, precio_anual_por_mes: 32.5, moneda: 'USD',
      limites: { usuarios: 20, clientes: 15000, prestamos_activos: 15000, sucursales: 12, productos: 40 },
      modulos: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll'],
      incluye: ['Todo lo incluido en Profesional', 'Contabilidad', 'Gestión de empleados', 'Nómina']
    },
    {
      plan: 'empresarial', nombre: 'Empresarial', precio_mensual: 69,
      precio_anual: 690, precio_anual_por_mes: 57.5, moneda: 'USD',
      limites: { usuarios: null, clientes: null, prestamos_activos: null, sucursales: null, productos: null },
      modulos: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll'],
      incluye: ['Todo lo incluido en Avanzado', 'Capacidad operativa ilimitada', 'Todos los módulos actuales']
    }
  ]
} as const;

export function algoBackPlansContractFixture(): typeof ALGOBACK_PLANS_CONTRACT_FIXTURE {
  return structuredClone(ALGOBACK_PLANS_CONTRACT_FIXTURE);
}
