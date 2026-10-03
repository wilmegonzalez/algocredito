/**
 * GET /api/w/planes con solo el contrato canónico de AlgoBack (codigo,
 * nombre, moneda, precios, limites, modulos). Sin red ni secretos.
 */
export const ALGOBACK_PLANS_CONTRACT_FIXTURE = {
  success: true,
  data: [
    {
      codigo: 'esencial',
      acepta_sin_rnc: true,
      nombre: 'Esencial',
      moneda: 'USD',
      precios: { mensual: 12, anual: 120, equivalente_mensual_anual: 10 },
      limites: { users: 2, clients: 500, activeLoans: 500, branches: 1, loanProducts: 3 },
      modulos: []
    },
    {
      codigo: 'profesional',
      acepta_sin_rnc: false,
      nombre: 'Profesional',
      moneda: 'USD',
      precios: { mensual: 24, anual: 240, equivalente_mensual_anual: 20 },
      limites: { users: 8, clients: 5000, activeLoans: 5000, branches: 5, loanProducts: 15 },
      modulos: ['collections', 'portfolio', 'cash']
    },
    {
      codigo: 'avanzado',
      acepta_sin_rnc: false,
      nombre: 'Avanzado',
      moneda: 'USD',
      precios: { mensual: 39, anual: 390, equivalente_mensual_anual: 32.5 },
      limites: { users: 20, clients: 15000, activeLoans: 15000, branches: 12, loanProducts: 40 },
      modulos: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
    },
    {
      codigo: 'empresarial',
      acepta_sin_rnc: false,
      nombre: 'Empresarial',
      moneda: 'USD',
      precios: { mensual: 69, anual: 690, equivalente_mensual_anual: 57.5 },
      limites: { users: null, clients: null, activeLoans: null, branches: null, loanProducts: null },
      modulos: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
    }
  ]
} as const;

export function algoBackPlansContractFixture(): typeof ALGOBACK_PLANS_CONTRACT_FIXTURE {
  return structuredClone(ALGOBACK_PLANS_CONTRACT_FIXTURE);
}

/**
 * La respuesta real actual de AlgoBack: el contrato canónico más los alias de
 * compatibilidad que hoy también envía (plan, precio_mensual,
 * precio_anual_por_mes e incluye vacío).
 */
export function algoBackPlansCurrentResponseFixture() {
  const value = algoBackPlansContractFixture();
  return {
    ...value,
    data: value.data.map(plan => ({
      ...plan,
      plan: plan.codigo,
      precio_mensual: plan.precios.mensual,
      precio_anual_por_mes: plan.precios.equivalente_mensual_anual,
      incluye: [] as string[]
    }))
  };
}

/** Synthetic contract fixture, not evidence of a deployed AlgoBack plan. */
export function algoBackInternalFullCatalogFixture() {
  const catalog=algoBackPlansContractFixture();
  const enterprise=catalog.data[3]!;
  return {success:true as const,data:[...catalog.data,{
    ...enterprise,codigo:'internal_full' as const,nombre:'Acceso interno',
    precios:{mensual:0,anual:0,equivalente_mensual_anual:0}
  }]};
}
