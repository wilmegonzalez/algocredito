import { z } from 'zod';
import {partialWithoutDefaults} from '../../shared/zod-compat.js';
import { money, reasonText } from '../../shared/http/request-helpers.js';

/**
 * Cargos del producto. `collection` dice cuándo y cómo se cobra el cargo:
 * hoy el único modelo soportado es `FIRST_INSTALLMENT` (sumado a la primera
 * cuota y cobrado con ella; el desembolso saca el capital íntegro). Las
 * variantes «retenido del desembolso» (`WITHHELD_FROM_DISBURSEMENT`) y
 * «sumado al capital» (`CAPITALIZED`) no están modeladas ni en el cuadro de
 * cuotas ni en la contabilidad: se rechazan con nombre y apellido en vez de
 * aceptarse en silencio y contabilizarse como si fueran el caso soportado.
 * Bloqueo de negocio documentado (ACCOUNTING_EVENT_COVERAGE.md).
 */
export const SUPPORTED_CHARGE_COLLECTIONS = ['FIRST_INSTALLMENT'] as const;
export const UNSUPPORTED_CHARGE_COLLECTIONS = ['WITHHELD_FROM_DISBURSEMENT', 'CAPITALIZED'] as const;
/*
 * 140: la clase de cada cargo decide su tratamiento contable (política de la
 * empresa): comisión de originación, servicio, gasto legal, seguro, impuesto
 * u otro. Interés y mora no son cargos: los calcula el motor del préstamo.
 */
export const PRODUCT_CHARGE_CATEGORIES = [
  'ORIGINATION_FEE', 'SERVICE_FEE', 'LEGAL_FEE', 'INSURANCE', 'TAX', 'OTHER'
] as const;
const chargeSchema = z.object({
  name: z.string().trim().min(2).max(120),
  kind: z.enum(['FIXED', 'PERCENT']),
  value: z.coerce.number().min(0).max(999_999_999),
  category: z.enum(PRODUCT_CHARGE_CATEGORIES).default('OTHER'),
  collection: z.enum([...SUPPORTED_CHARGE_COLLECTIONS, ...UNSUPPORTED_CHARGE_COLLECTIONS])
    .default('FIRST_INSTALLMENT')
}).strict().superRefine((charge, context) => {
  if ((UNSUPPORTED_CHARGE_COLLECTIONS as readonly string[]).includes(charge.collection)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['collection'],
      message: 'Este modo de cobro del cargo (retenido del desembolso o capitalizado) todavía no está '
        + 'soportado: el sistema solo cobra cargos con la primera cuota.'
    });
  }
});

const requirementSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,60}$/),
  label: z.string().trim().min(2).max(160),
  minimum: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(20).default(1),
  required: z.boolean().default(true)
}).strict();

const productObjectSchema = z.object({
  name: z.string().trim().min(3).max(120),
  description: z.string().trim().max(1000).optional().nullable(),
  minimumAmount: money,
  maximumAmount: money,
  annualInterestRate: z.coerce.number().min(0).max(500),
  /*
   * El rango es opcional y va entero o no va.
   *
   * Sin rango, `annualInterestRate` es la tasa del producto y no se puede
   * elegir otra: es la conducta que tenían todos los productos antes de
   * existir estas dos columnas, y la que conservan mientras nadie las toque.
   *
   * Con rango, `annualInterestRate` pasa a ser la tasa sugerida —la que se
   * propone por defecto al registrar— y quien registra puede moverla dentro
   * de los límites.
   */
  minimumInterestRate: z.coerce.number().min(0).max(500).nullable().default(null),
  maximumInterestRate: z.coerce.number().min(0).max(500).nullable().default(null),
  calculationMethod: z.enum(['FRENCH_AMORTIZATION', 'FLAT_INTEREST']),
  minimumInstallments: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(520),
  maximumInstallments: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(520),
  allowedFrequencies: z.array(
    z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY'])
  ).min(1).max(3),
  gracePeriodDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).max(365),
  lateFeePercent: z.coerce.number().min(0).max(500),
  /*
   * FLAT: porcentaje del saldo vencido, una sola vez. DAILY: tasa anual
   * prorrateada por día de atraso. El mismo número significa cosas muy
   * distintas en cada modo, así que se elige a propósito y no se deduce.
   */
  lateFeeMode: z.enum(['FLAT', 'DAILY']).default('FLAT'),
  fixedPenalty: z.coerce.number().min(0).max(999_999_999),
  charges: z.array(chargeSchema).max(20).default([]),
  requiredGuarantees: z.array(requirementSchema).max(20).default([]),
  requiredDocuments: z.array(requirementSchema).max(20).default([]),
  approvalRules: z.object({
    minimumApprovals: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(5).default(1),
    requireOwnerAbove: z.coerce.number().min(0).max(999_999_999).optional().nullable()
  }).strict(),
  isActive: z.boolean().default(true)
}).strict();

const validateProductBounds = (
  data: z.infer<typeof productObjectSchema>,
  context: z.RefinementCtx
) => {
  if (data.maximumAmount < data.minimumAmount) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumAmount'],
      message: 'Monto máximo debe ser igual o mayor al mínimo.'
    });
  }
  if (data.maximumInstallments < data.minimumInstallments) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumInstallments'],
      message: 'Cuotas máximas deben ser iguales o mayores al mínimo.'
    });
  }
  const tieneMinimo = data.minimumInterestRate !== null
    && data.minimumInterestRate !== undefined;
  const tieneMaximo = data.maximumInterestRate !== null
    && data.maximumInterestRate !== undefined;
  if (tieneMinimo !== tieneMaximo) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: [tieneMinimo ? 'maximumInterestRate' : 'minimumInterestRate'],
      message: 'Indica las dos tasas del rango, o ninguna para dejar tasa fija.'
    });
  }
  if (tieneMinimo && tieneMaximo) {
    if (data.maximumInterestRate! < data.minimumInterestRate!) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['maximumInterestRate'],
        message: 'Tasa máxima debe ser igual o mayor a la mínima.'
      });
    } else if (
      data.annualInterestRate < data.minimumInterestRate!
      || data.annualInterestRate > data.maximumInterestRate!
    ) {
      // La tasa sugerida no puede contradecir al rango que la contiene: sería
      // proponer por defecto un valor que el propio producto rechaza.
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['annualInterestRate'],
        message: 'La tasa sugerida debe estar dentro del rango.'
      });
    }
  }
  if (new Set(data.allowedFrequencies).size !== data.allowedFrequencies.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowedFrequencies'],
      message: 'No repitas frecuencias.'
    });
  }
};

export const productSchema = productObjectSchema.superRefine(validateProductBounds);

export const productUpdateSchema = partialWithoutDefaults(productObjectSchema).extend({
  reason: reasonText(1000)
}).strict().superRefine((data, context) => {
  if (
    data.minimumAmount !== undefined
    && data.maximumAmount !== undefined
    && data.maximumAmount < data.minimumAmount
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumAmount'],
      message: 'Monto máximo debe ser igual o mayor al mínimo.'
    });
  }
  if (
    data.minimumInstallments !== undefined
    && data.maximumInstallments !== undefined
    && data.maximumInstallments < data.minimumInstallments
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['maximumInstallments'],
      message: 'Cuotas máximas deben ser iguales o mayores al mínimo.'
    });
  }
  if (
    data.allowedFrequencies
    && new Set(data.allowedFrequencies).size !== data.allowedFrequencies.length
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowedFrequencies'],
      message: 'No repitas frecuencias.'
    });
  }
});

export const productDeactivationSchema = z.object({
  reason: reasonText(1000)
}).strict();
