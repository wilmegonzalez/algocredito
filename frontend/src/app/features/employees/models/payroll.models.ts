import type { PageInfo } from '../../customers/models/customers.models';

export type PayrollStatus =
  | 'DRAFT' | 'CALCULATED' | 'IN_REVIEW' | 'APPROVED' | 'CLOSED' | 'CANCELED';

export interface PayrollPeriod {
  id: string;
  code: string;
  name: string;
  branchId: string | null;
  branchName: string | null;
  startsOn: string;
  endsOn: string;
  payDate: string;
  payFrequency: string;
  currency: string;
  status: PayrollStatus;
  employeeCount: number;
  totalGross: number;
  totalDeductions: number;
  totalNet: number;
  calculatedAt: string | null;
  calculatedByName: string | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  canceledAt: string | null;
  canceledByName: string | null;
  cancelReason: string | null;
  notes: string | null;
  createdAt: string;
}

export interface PayrollPeriodsPage {
  items: PayrollPeriod[];
  pagination: PageInfo;
}

export interface PayrollLine {
  id: string;
  conceptId?: string | null;
  kind: 'EARNING' | 'DEDUCTION';
  code: string;
  label: string;
  calculation: string;
  rate: number | null;
  amount: number;
  source: string;
  basisSnapshot?: PayrollBasisSnapshot | null;
}

export interface PayrollBasisSnapshot {
  version: 1;
  mode: 'CUSTOM_EARNING_CODES' | 'LEGACY';
  calculation: string;
  includedEarningCodes: string[];
  includedEarnings: Array<{ code: string; label: string; amount: string }>;
  excludedDeductionCodes: string[];
  excludedDeductions: Array<{ code: string; label: string; amount: string }>;
  baseBeforeDeductions: string;
  excludedDeductionsAmount: string;
  baseAfterDeductions: string;
  baseCapAmount: string | null;
  baseAfterCap: string;
}

/**
 * Renglón de un empleado dentro del período.
 *
 * `employeeSnapshot` es lo que valía el empleado **al calcular**, no lo que
 * vale hoy. Es lo que permite reimprimir un volante de hace seis meses con
 * las cifras que de verdad se pagaron.
 */
export interface EmployeeSnapshot {
  employeeCode?: string;
  fullName?: string;
  position?: string;
  branchName?: string | null;
  department?: string | null;
}

export interface PayrollItem {
  id: string;
  employeeId: string;
  /** Lo que valía el empleado al calcular, no lo que vale hoy. */
  employeeSnapshot: EmployeeSnapshot;
  baseSalary: number;
  currency: string;
  workedDays: number | null;
  overtimeHours: number;
  grossAmount: number;
  deductionsAmount: number;
  netAmount: number;
  lines?: PayrollLine[];
}

export interface PayrollPeriodDetail {
  period: PayrollPeriod;
  items: PayrollItem[];
  /** Acciones que el estado permite ahora mismo, decididas por el servidor. */
  allowed: {
    calculate: boolean;
    review: boolean;
    approve: boolean;
    close: boolean;
    cancel: boolean;
    edit: boolean;
  };
}

export interface PayrollPeriodForm {
  name: string;
  branchId: string;
  startsOn: string;
  endsOn: string;
  payDate: string;
  payFrequency: string;
  currency: string;
  notes: string;
}

/**
 * Concepto configurable de nómina.
 *
 * El sistema aporta el mecanismo —fijo, porcentaje, por hora— y la empresa
 * los valores. No hay ninguna tasa fiscal escrita en el código.
 */
/**
 * Un tramo de una escala progresiva, escrito como lo publica la autoridad
 * fiscal: desde qué monto aplica, qué porcentaje sobre el excedente, y qué
 * importe fijo arrastran los tramos anteriores.
 */
export interface PayrollScaleBracket {
  from: number;
  rate: number;
  fixed: number;
}

export type PayrollCalculation =
  | 'FIXED' | 'PERCENT_OF_BASE' | 'PERCENT_OF_GROSS'
  | 'PER_HOUR' | 'MANUAL' | 'PROGRESSIVE_SCALE';

export interface PayrollConcept {
  id: string;
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  calculation: PayrollCalculation;
  value: number;
  /** Tope del importe resultante. */
  capAmount: number | null;
  /** Techo del salario o bruto que entra al cálculo, no del resultado. */
  baseCapAmount?: number | null;
  /** Deducciones que se restan de la base antes de calcular. */
  baseExcludeCodes?: string[] | null;
  /** null conserva el criterio anterior; [] define una base sin ingresos. */
  baseIncludeEarningCodes?: string[] | null;
  brackets?: PayrollScaleBracket[] | null;
  bracketPeriod?: 'ANNUAL' | 'MONTHLY' | null;
  appliesByDefault: boolean;
  isActive: boolean;
  sortOrder: number;
  notes: string | null;
  createdAt: string;
}

export interface PayrollConceptForm {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  calculation: PayrollCalculation;
  value: number | null;
  capAmount: number | null;
  baseCapAmount: number | null;
  /** Se edita como texto separado por comas y se envía como arreglo. */
  baseExcludeCodesText: string;
  /** null/false conserva el mecanismo previo del concepto. */
  customBaseEnabled: boolean;
  baseIncludeEarningCodes: string[];
  brackets: PayrollScaleBracket[];
  bracketPeriod: 'ANNUAL' | 'MONTHLY';
  appliesByDefault: boolean;
  isActive: boolean;
  sortOrder: number;
  notes: string;
}
