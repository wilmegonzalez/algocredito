/**
 * Función operativa vigente y contexto de la sesión (`GET /dashboard/context`).
 *
 * Es transversal: lo usa el armazón, el menú, la caja y los pagos. Vive en
 * `shared` para que `core` no dependa de una feature.
 */
export type HomeFunctionCode = 'GENERAL' | 'CASHIER' | 'CASH_OFFICER' | 'BUSINESS_OFFICER';

export interface OperationalContext {
  operationalDate: string;
  functionCode: HomeFunctionCode;
  cashierCode: string | null;
  branch: { id: string; name: string } | null;
  primaryBranch: { id: string; name: string } | null;
  viewingAllBranches: boolean;
  register: { name: string; code: string; branchName: string } | null;
  session: { id: string; status: string; sessionCode: string } | null;
}
