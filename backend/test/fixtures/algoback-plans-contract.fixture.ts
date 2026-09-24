/**
 * GET /api/w/planes tal como lo publica AlgoBack (contrato centralizado).
 * Sin red ni secretos. `plan`, `precio_*`, límites en español e `incluye` son
 * del modelo interno de AlgoCrédito y NO forman parte de esta respuesta.
 */
export const ALGOBACK_PLANS_CONTRACT_FIXTURE = {
  success: true,
  data: [
    {
      codigo: 'esencial',
      nombre: 'Esencial',
      moneda: 'USD',
      precios: { mensual: 12, anual: 120, equivalente_mensual_anual: 10 },
      limites: { users: 2, clients: 500, activeLoans: 500, branches: 1, loanProducts: 3 },
      modulos: []
    },
    {
      codigo: 'profesional',
      nombre: 'Profesional',
      moneda: 'USD',
      precios: { mensual: 24, anual: 240, equivalente_mensual_anual: 20 },
      limites: { users: 8, clients: 5000, activeLoans: 5000, branches: 5, loanProducts: 15 },
      modulos: ['collections', 'portfolio', 'cash']
    },
    {
      codigo: 'avanzado',
      nombre: 'Avanzado',
      moneda: 'USD',
      precios: { mensual: 39, anual: 390, equivalente_mensual_anual: 32.5 },
      limites: { users: 20, clients: 15000, activeLoans: 15000, branches: 12, loanProducts: 40 },
      modulos: ['collections', 'portfolio', 'cash', 'accounting', 'employees', 'payroll']
    },
    {
      codigo: 'empresarial',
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
