import type {
  ContractType,
  Employee,
  EmployeeForm,
  EmployeeStatus,
  PayFrequency
} from '../models/employees.models';
import type { PayrollStatus } from '../models/payroll.models';
import { formatIdentityDocument } from '../../../shared/utils/input-mask';

/** Etiquetas en el idioma de quien las lee, no el código interno. */
export const EMPLOYEE_STATUS_LABELS: Readonly<Record<EmployeeStatus, string>> = {
  ACTIVE: 'Activo',
  INACTIVE: 'Inactivo',
  TERMINATED: 'Dado de baja'
};

export const CONTRACT_TYPE_LABELS: Readonly<Record<ContractType, string>> = {
  INDEFINITE: 'Indefinido',
  FIXED_TERM: 'Plazo fijo',
  TEMPORARY: 'Temporal',
  SERVICES: 'Prestación de servicios',
  TRIAL: 'Período de prueba'
};

export const PAY_FREQUENCY_LABELS: Readonly<Record<PayFrequency, string>> = {
  MONTHLY: 'Mensual',
  BIWEEKLY: 'Quincenal',
  FORTNIGHTLY: 'Catorcenal',
  WEEKLY: 'Semanal'
};

export const PAYROLL_STATUS_LABELS: Readonly<Record<PayrollStatus, string>> = {
  DRAFT: 'Borrador',
  CALCULATED: 'Calculada',
  IN_REVIEW: 'En revisión',
  APPROVED: 'Aprobada',
  CLOSED: 'Cerrada',
  CANCELED: 'Anulada'
};

export function employeeStatusLabel(status: string): string {
  return EMPLOYEE_STATUS_LABELS[status as EmployeeStatus] ?? status;
}

export function contractTypeLabel(value: string): string {
  return CONTRACT_TYPE_LABELS[value as ContractType] ?? value;
}

export function payFrequencyLabel(value: string): string {
  return PAY_FREQUENCY_LABELS[value as PayFrequency] ?? value;
}

export function payrollStatusLabel(status: string): string {
  return PAYROLL_STATUS_LABELS[status as PayrollStatus] ?? status;
}

/** Formulario vacío para un alta. */
export function createEmptyEmployeeForm(currency = 'DOP'): EmployeeForm {
  return {
    firstName: '', lastName: '', documentType: 'CEDULA', documentNumber: '',
    issuingCountry: '', email: '', phone: '', address: '', branchId: '',
    department: '', position: '', hiredOn: '', contractType: 'INDEFINITE',
    contractStartsOn: '', contractEndsOn: '', baseSalary: null, currency,
    payFrequency: 'MONTHLY', bankName: '', bankAccountType: '',
    bankAccountNumber: '', notes: '', userId: ''
  };
}

/**
 * Rellena el formulario desde una ficha existente.
 *
 * Los campos salariales pueden no venir: sin `employees.salary.view` el
 * servidor no los envía. Se dejan vacíos en lugar de en cero, porque un cero
 * enviado de vuelta **borraría el sueldo real**.
 */
export function employeeToForm(
  employee: Employee,
  currency = 'DOP'
): EmployeeForm {
  return {
    ...createEmptyEmployeeForm(currency),
    firstName: employee.firstName,
    lastName: employee.lastName,
    documentType: employee.documentType,
    documentNumber: formatIdentityDocument(employee.documentNumber, employee.documentType),
    issuingCountry: employee.issuingCountry ?? '',
    email: employee.email ?? '',
    phone: employee.phone ?? '',
    address: employee.address ?? '',
    branchId: employee.branchId ?? '',
    department: employee.department ?? '',
    position: employee.position,
    hiredOn: employee.hiredOn,
    contractType: employee.contractType,
    contractStartsOn: employee.contractStartsOn ?? '',
    contractEndsOn: employee.contractEndsOn ?? '',
    baseSalary: employee.baseSalary ?? null,
    currency: employee.currency ?? currency,
    payFrequency: employee.payFrequency ?? 'MONTHLY',
    bankName: employee.bankName ?? '',
    bankAccountType: employee.bankAccountType ?? '',
    bankAccountNumber: employee.bankAccountNumber ?? '',
    notes: employee.notes ?? '',
    userId: employee.userId ?? ''
  };
}

/**
 * Qué se envía al guardar.
 *
 * En una edición **el salario no viaja**: tiene su propia ruta y su propio
 * permiso. Si viajara aquí, quien solo puede editar la ficha movería sueldos
 * sin dejar constancia en el historial.
 */
export function employeePayload(
  form: EmployeeForm,
  mode: 'create' | 'edit'
): Record<string, unknown> {
  const shared = {
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    documentType: form.documentType,
    // Los separadores son presentación; la API conserva el documento numérico.
    documentNumber: form.documentType === 'CEDULA' || form.documentType === 'RNC'
      ? form.documentNumber.replace(/[\s-]/g, '') : form.documentNumber.trim(),
    issuingCountry: form.issuingCountry.trim(),
    email: form.email.trim(),
    phone: form.phone.trim(),
    address: form.address.trim(),
    branchId: form.branchId,
    department: form.department.trim(),
    position: form.position.trim(),
    hiredOn: form.hiredOn,
    contractType: form.contractType,
    contractStartsOn: form.contractStartsOn,
    contractEndsOn: form.contractEndsOn,
    bankName: form.bankName.trim(),
    bankAccountType: form.bankAccountType.trim(),
    bankAccountNumber: form.bankAccountNumber.trim(),
    notes: form.notes.trim(),
    userId: form.userId
  };
  if (mode === 'edit') return shared;
  return {
    ...shared,
    baseSalary: form.baseSalary ?? 0,
    currency: form.currency,
    payFrequency: form.payFrequency
  };
}

/** Un contrato a plazo fijo sin fecha de fin no es a plazo fijo. */
export function employeeFormError(form: EmployeeForm): string {
  if (form.firstName.trim().length < 2) return 'Escribe el nombre.';
  if (form.lastName.trim().length < 2) return 'Escribe el apellido.';
  if (form.position.trim().length < 2) return 'Indica el cargo.';
  if (!form.hiredOn) return 'Indica la fecha de contratación.';
  if (form.contractType === 'FIXED_TERM' && !form.contractEndsOn) {
    return 'Un contrato a plazo fijo necesita fecha de finalización.';
  }
  if (
    form.contractStartsOn && form.contractEndsOn
    && form.contractEndsOn < form.contractStartsOn
  ) {
    return 'La finalización no puede ser anterior al inicio del contrato.';
  }
  return '';
}

/** Tono del aviso de contrato: rojo si venció, ámbar si está cerca. */
export function contractTone(
  days: number | null
): 'DANGER' | 'WARNING' | 'NEUTRAL' {
  if (days === null) return 'NEUTRAL';
  if (days < 0) return 'DANGER';
  if (days <= 30) return 'WARNING';
  return 'NEUTRAL';
}
