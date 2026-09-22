import type { PageInfo } from '../../customers/models/customers.models';

export type EmployeeStatus = 'ACTIVE' | 'INACTIVE' | 'TERMINATED';

export type ContractType =
  | 'INDEFINITE' | 'FIXED_TERM' | 'TEMPORARY' | 'SERVICES' | 'TRIAL';

export type PayFrequency = 'MONTHLY' | 'BIWEEKLY' | 'WEEKLY' | 'FORTNIGHTLY';

/**
 * Ficha del empleado.
 *
 * Los campos salariales son **opcionales en el tipo** a propósito: sin el
 * permiso `employees.salary.view` el servidor no los envía, y marcarlos como
 * obligatorios obligaría a inventar ceros que la pantalla acabaría pintando
 * como si fueran el sueldo real.
 */
export interface Employee {
  id: string;
  employeeCode: string;
  userId: string | null;
  userName: string | null;
  firstName: string;
  lastName: string;
  fullName: string;
  documentType: string;
  documentNumber: string | null;
  issuingCountry: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  branchId: string | null;
  branchName: string | null;
  department: string | null;
  position: string;
  hiredOn: string;
  status: EmployeeStatus;
  terminatedOn: string | null;
  terminationReason: string | null;
  contractType: ContractType;
  contractStartsOn: string | null;
  contractEndsOn: string | null;
  notes: string | null;
  createdAt: string;
  /**
   * Días para que venza el contrato, contados por la base con su fecha
   * operativa. Nulo si no hay fecha o la persona ya no está activa: la
   * ausencia de aviso, no un aviso vacío.
   */
  contractDaysRemaining: number | null;
  baseSalary?: number;
  currency?: string;
  payFrequency?: PayFrequency;
  bankName?: string | null;
  bankAccountType?: string | null;
  bankAccountNumber?: string | null;
  /** El servidor omitió los importes: no significa que gane cero. */
  salaryHidden?: true;
}

export interface EmployeesPage {
  items: Employee[];
  pagination: PageInfo;
}

export interface EmployeeHistoryEntry {
  id: string;
  changeType: string;
  previousValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  effectiveOn: string;
  reason: string;
  createdAt: string;
  changedByName: string;
  salaryHidden?: true;
}

export interface EmployeeForm {
  firstName: string;
  lastName: string;
  documentType: string;
  documentNumber: string;
  issuingCountry: string;
  email: string;
  phone: string;
  address: string;
  branchId: string;
  department: string;
  position: string;
  hiredOn: string;
  contractType: ContractType;
  contractStartsOn: string;
  contractEndsOn: string;
  baseSalary: number | null;
  currency: string;
  payFrequency: PayFrequency;
  bankName: string;
  bankAccountType: string;
  bankAccountNumber: string;
  notes: string;
  userId: string;
}

export interface EmployeeDocument {
  id: string;
  documentType: string;
  title: string;
  version: number;
  integritySha256: string;
  isArchived: boolean;
  archiveReason: string | null;
  createdAt: string;
  uploadedByName: string;
  originalName: string;
  mimeType: string;
  byteSize: number;
}

export interface EmployeeAdvance {
  id: string;
  grantedOn: string;
  amount: number;
  currency: string;
  installments: number;
  installmentAmount: number;
  outstanding: number;
  status: 'ACTIVE' | 'SETTLED' | 'CANCELED';
  reason: string;
  createdByName: string;
  createdAt: string;
}
