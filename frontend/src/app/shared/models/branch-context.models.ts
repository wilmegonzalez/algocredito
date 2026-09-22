export interface BranchSummary {
  id: string;
  code: string;
  name: string;
  isMain: boolean;
  /** Moneda con la que opera la sucursal. Sus cajas y bóveda la heredan. */
  currency: string;
  isPrimary: boolean;
}

export interface BranchContextResponse {
  mode: 'ALL' | 'BRANCH';
  branchId: string | null;
  canViewAll: boolean;
  allowedBranchIds: string[];
  branches: BranchSummary[];
}
