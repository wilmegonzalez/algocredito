import { z } from 'zod';
import {
  dateText,
  money,
  reasonText,
  uuid
} from '../../shared/http/request-helpers.js';
import { paginationQuerySchema } from '../../shared/http/pagination.js';

export const PAYROLL_STATUSES = [
  'DRAFT', 'CALCULATED', 'IN_REVIEW', 'APPROVED', 'CLOSED', 'CANCELED'
] as const;

/*
 * Los mecanismos, no las tasas.
 *
 * `PERCENT_OF_BASE` y `PERCENT_OF_GROSS` son formas de calcular; el número
 * lo pone la empresa. Aquí no hay ningún porcentaje escrito.
 */
/** Importe que puede ser cero, a diferencia de `money`. */
const nonNegativeMoney = z.coerce.number().min(0).max(999_999_999)
  .refine(
    (valor) => Math.abs(valor * 100 - Math.round(valor * 100)) < 1e-7,
    'El monto puede tener como máximo dos decimales.'
  );

export const CONCEPT_CALCULATIONS = [
  'FIXED', 'PERCENT_OF_BASE', 'PERCENT_OF_GROSS', 'PER_HOUR', 'MANUAL',
  'PROGRESSIVE_SCALE'
] as const;

/**
 * Un tramo de una escala progresiva, tal como lo publica la autoridad fiscal:
 * desde qué monto aplica, qué porcentaje sobre el excedente, y qué importe
 * fijo arrastran los tramos anteriores.
 */
export const scaleBracketSchema = z.object({
  /*
   * Cero es un valor legítimo aquí y `money` no lo admite: exige un importe
   * positivo. El primer tramo de cualquier escala empieza en cero y no
   * arrastra nada fijo, así que necesita su propio tipo.
   */
  from: nonNegativeMoney,
  rate: z.coerce.number().min(0).max(100),
  fixed: nonNegativeMoney
}).strict();

export const payrollPeriodSchema = z.object({
  name: z.string().trim().min(3).max(120),
  branchId: z.union([uuid, z.literal('')]).default(''),
  startsOn: dateText,
  endsOn: dateText,
  payDate: dateText,
  payFrequency: z.enum(['MONTHLY', 'BIWEEKLY', 'WEEKLY', 'FORTNIGHTLY']),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('DOP'),
  notes: z.union([z.string().trim().max(2000), z.literal('')]).default('')
}).strict().superRefine((data, context) => {
  if (data.endsOn < data.startsOn) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['endsOn'],
      message: 'El período no puede terminar antes de empezar.'
    });
  }
  if (data.payDate < data.startsOn) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['payDate'],
      message: 'La fecha de pago no puede ser anterior al inicio del período.'
    });
  }
});

/** Ajustes por empleado al calcular: días, horas y líneas manuales. */
const manualLineSchema = z.object({
  /** Concepto configurado para un ingreso puntual, cuando corresponda. */
  conceptId: uuid.optional(),
  code: z.string().trim().min(2).max(40),
  label: z.string().trim().min(2).max(120),
  kind: z.enum(['EARNING', 'DEDUCTION']),
  amount: money
}).strict();

export const payrollCalculationSchema = z.object({
  /*
   * Vacío significa «toda la plantilla activa del alcance». Indicar
   * empleados permite recalcular solo a quien cambió sin volver a tocar a
   * los demás.
   */
  employeeIds: z.array(uuid).max(2000).default([]),
  adjustments: z.array(z.object({
    employeeId: uuid,
    workedDays: z.union([
      z.coerce.number().min(0).max(366), z.literal('')
    ]).prefault(''),
    overtimeHours: z.coerce.number().min(0).max(400).default(0),
    manualLines: z.array(manualLineSchema).max(40).default([]),
    /** Los adelantos se descuentan salvo que se pida lo contrario. */
    skipAdvances: z.boolean().default(false)
  }).strict()).max(2000).default([])
}).strict();

export const payrollDecisionSchema = z.object({
  notes: z.union([z.string().trim().max(2000), z.literal('')]).default('')
}).strict();

export const payrollCancellationSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const payrollListSchema = paginationQuerySchema.extend({
  status: z.union([z.enum(PAYROLL_STATUSES), z.literal('')]).catch(''),
  branchId: z.union([uuid, z.literal('')]).catch(''),
  from: z.union([dateText, z.literal('')]).catch(''),
  to: z.union([dateText, z.literal('')]).catch('')
}).strict();

export const payrollConceptSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/, {
    message: 'El código usa mayúsculas, números y guion bajo.'
  }),
  name: z.string().trim().min(2).max(120),
  kind: z.enum(['EARNING', 'DEDUCTION']),
  calculation: z.enum(CONCEPT_CALCULATIONS),
  value: z.coerce.number().min(0).max(1_000_000),
  capAmount: z.union([money, z.literal('')]).default(''),
  /** Techo del salario o bruto que entra al cálculo, no del resultado. */
  baseCapAmount: z.union([money, z.literal('')]).default(''),
  /** Deducciones que se restan de la base antes de calcular. */
  baseExcludeCodes: z.array(
    z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/)
  ).max(20).default([]),
  /**
   * null mantiene la base previa del concepto; [] significa base cero.
   * BASE_SALARY identifica el salario ordinario del período.
   */
  baseIncludeEarningCodes: z.array(
    z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/)
  ).max(40).nullable().default(null),
  brackets: z.array(scaleBracketSchema).max(20).default([]),
  bracketPeriod: z.enum(['ANNUAL', 'MONTHLY']).default('ANNUAL'),
  appliesByDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(9999).default(100),
  notes: z.union([z.string().trim().max(1000), z.literal('')]).default('')
}).strict().superRefine((data, context) => {
  if (data.code === 'BASE_SALARY') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['code'],
      message: 'BASE_SALARY está reservado para el salario ordinario.'
    });
  }
  // Un porcentaje mayor que 100 casi siempre es un cero de más.
  const isPercent = data.calculation === 'PERCENT_OF_BASE'
    || data.calculation === 'PERCENT_OF_GROSS';
  if (isPercent && data.value > 100) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['value'],
      message: 'Un porcentaje no puede superar 100.'
    });
  }
  /*
   * Una escala sin tramos no calcula nada, y unos tramos colgando de un
   * concepto que no es escala son cifras que alguien leerá como vigentes.
   */
  const esEscala = data.calculation === 'PROGRESSIVE_SCALE';
  if (esEscala && data.brackets.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['brackets'],
      message: 'Una escala progresiva necesita al menos un tramo.'
    });
  }
  if (!esEscala && data.brackets.length > 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['brackets'],
      message: 'Los tramos solo aplican a una escala progresiva.'
    });
  }
  if (data.baseIncludeEarningCodes !== null) {
    const permiteBase = data.calculation === 'PERCENT_OF_BASE'
      || data.calculation === 'PERCENT_OF_GROSS'
      || data.calculation === 'PROGRESSIVE_SCALE';
    if (data.kind !== 'DEDUCTION' || !permiteBase) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseIncludeEarningCodes'],
        message: 'La selección de ingresos solo aplica a deducciones con base.'
      });
    }
    if (new Set(data.baseIncludeEarningCodes).size !== data.baseIncludeEarningCodes.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['baseIncludeEarningCodes'],
        message: 'No repitas ingresos en la base.'
      });
    }
  }
  // Dos tramos que empiezan en el mismo monto dejan el impuesto a merced del
  // orden de lectura.
  const inicios = data.brackets.map((tramo) => Number(tramo.from));
  if (new Set(inicios).size !== inicios.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['brackets'],
      message: 'Dos tramos no pueden empezar en el mismo monto.'
    });
  }
});

export const employeeAdvanceSchema = z.object({
  employeeId: uuid,
  grantedOn: dateText,
  amount: money,
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default('DOP'),
  installments: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(60),
  reason: reasonText(1000)
}).strict();

export type PayrollCalculationInput = z.infer<typeof payrollCalculationSchema>;

/** Qué plantilla de conceptos se aplica a la empresa. */
export const payrollPresetSchema = z.object({
  preset: z.enum(['DO'])
}).strict();
