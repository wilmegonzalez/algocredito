import { z } from 'zod';
import {
  dateText,
  money,
  reasonText,
  uuid
} from '../../shared/http/request-helpers.js';
import { paginationQuerySchema } from '../../shared/http/pagination.js';

/*
 * Ningún impuesto ni regla laboral está escrito aquí.
 *
 * Los tipos de contrato y las frecuencias de pago son vocabulario laboral
 * general, no reglas fiscales: describen la forma del vínculo, no cuánto se
 * retiene. Todo lo que retiene o suma dinero vive en `payroll_concepts`, que
 * cada empresa configura.
 */
export const CONTRACT_TYPES = [
  'INDEFINITE', 'FIXED_TERM', 'TEMPORARY', 'SERVICES', 'TRIAL'
] as const;

export const PAY_FREQUENCIES = [
  'MONTHLY', 'BIWEEKLY', 'WEEKLY', 'FORTNIGHTLY'
] as const;

export const EMPLOYEE_STATUSES = ['ACTIVE', 'INACTIVE', 'TERMINATED'] as const;

const optionalText = (max: number) =>
  z.union([z.string().trim().max(max), z.literal('')]).default('');

const employeeBody = {
  firstName: z.string().trim().min(2).max(80),
  lastName: z.string().trim().min(2).max(80),
  documentType: z.enum(['CEDULA', 'PASSPORT', 'RNC', 'OTHER']).default('CEDULA'),
  documentNumber: optionalText(40),
  issuingCountry: optionalText(2),
  email: z.union([z.string().trim().email().max(254), z.literal('')]).default(''),
  phone: optionalText(40),
  address: optionalText(240),
  branchId: z.union([uuid, z.literal('')]).default(''),
  department: optionalText(80),
  position: z.string().trim().min(2).max(80),
  hiredOn: dateText,
  contractType: z.enum(CONTRACT_TYPES).default('INDEFINITE'),
  contractStartsOn: z.union([dateText, z.literal('')]).default(''),
  contractEndsOn: z.union([dateText, z.literal('')]).default(''),
  baseSalary: money,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('DOP'),
  payFrequency: z.enum(PAY_FREQUENCIES).default('MONTHLY'),
  bankName: optionalText(120),
  bankAccountType: optionalText(20),
  bankAccountNumber: optionalText(60),
  notes: optionalText(2000),
  /*
   * Vínculo opcional con una cuenta de acceso. Vacío significa «sin
   * usuario», que es lo normal en quien cobra nómina y no usa el sistema.
   */
  userId: z.union([uuid, z.literal('')]).default('')
};

/** Un contrato a plazo fijo sin fecha de fin no es a plazo fijo. */
function assertContractShape(
  data: { contractType: string; contractStartsOn: string; contractEndsOn: string },
  context: z.RefinementCtx
): void {
  if (data.contractType === 'FIXED_TERM' && !data.contractEndsOn) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contractEndsOn'],
      message: 'Un contrato a plazo fijo necesita fecha de finalización.'
    });
  }
  if (
    data.contractStartsOn && data.contractEndsOn
    && data.contractEndsOn < data.contractStartsOn
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['contractEndsOn'],
      message: 'La finalización no puede ser anterior al inicio del contrato.'
    });
  }
}

export const employeeCreateSchema = z.object(employeeBody)
  .strict()
  .superRefine(assertContractShape);

export const employeeUpdateSchema = z.object(employeeBody)
  // La ficha no modifica remuneración; esos campos tienen su propia ruta y permiso.
  .omit({ baseSalary: true, currency: true, payFrequency: true })
  .strict()
  .superRefine(assertContractShape);

/**
 * Cambiar el salario exige motivo y fecha de efecto.
 *
 * Va por su propia ruta y su propio permiso porque no es un dato más de la
 * ficha: alimenta la nómina y queda en el historial laboral. Editar el resto
 * de la ficha no debería poder mover un sueldo sin dejar constancia.
 */
export const employeeSalarySchema = z.object({
  baseSalary: money,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/),
  effectiveOn: dateText,
  reason: reasonText(1000)
}).strict();

/** Baja del empleado. El motivo es obligatorio: explica el hueco en nómina. */
export const employeeTerminationSchema = z.object({
  terminatedOn: dateText,
  reason: reasonText(1000)
}).strict();

export const employeeReactivationSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const employeeListSchema = paginationQuerySchema.extend({
  q: z.string().trim().max(120).catch(''),
  status: z.union([z.enum(EMPLOYEE_STATUSES), z.literal('')]).catch(''),
  branchId: z.union([uuid, z.literal('')]).catch(''),
  department: z.string().trim().max(80).catch(''),
  /** Contratos que vencen dentro de N días. Vacío no filtra. */
  contractExpiringInDays: z.union([
    z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(365),
    z.literal('')
  ]).catch('')
}).strict();

export type EmployeeCreateInput = z.infer<typeof employeeCreateSchema>;
export type EmployeeListQuery = z.infer<typeof employeeListSchema>;
