import { z } from 'zod';
import {partialWithoutDefaults} from '../../shared/zod-compat.js';
import {
  dateText,
  loanSchema,
  optionalText,
  uuid,
  reasonText
} from '../../shared/http/request-helpers.js';

export { loanSchema };

export const loanReviewSchema = z.object({
  action: z.enum(['APPROVE', 'REJECT']),
  reason: reasonText(1000)
}).strict();

export const loanUpdateSchema = partialWithoutDefaults(loanSchema.omit({
  disbursementDate: true
})).extend({
  reason: reasonText(1000)
}).strict().superRefine((data, context) => {
  const changedFields = Object.keys(data).filter((key) => key !== 'reason');
  if (changedFields.length === 0) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Indica al menos un término que deseas modificar.'
    });
  }
});

/**
 * Confirmación de desembolso.
 *
 * El método importa: en efectivo, el dinero sale de una caja concreta y hay
 * que decir con qué billetes se entrega. Por transferencia o cheque el dinero
 * no pasa por ninguna gaveta, así que no se admite ninguna de las dos cosas
 * —aceptarlas sería dejar registrar una salida de caja que nunca ocurrió—.
 */
export const loanDisbursementSchema = z.object({
  reason: optionalText(500),
  expectedLoanId: uuid.optional(),
  method: z.enum(['CASH', 'TRANSFER', 'CHECK']).default('TRANSFER'),
  /** Caja de la que sale el efectivo; por omisión, la jornada abierta propia. */
  cashSessionId: uuid.optional(),
  denominationLines: z.array(z.object({
    denominationId: uuid,
    quantity: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1_000_000)
  }).strict()).max(30).default([])
}).strict().superRefine((data, context) => {
  if (data.method === 'CASH' && !data.denominationLines.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['denominationLines'],
      message: 'Indica con qué denominaciones se entrega el efectivo.'
    });
  }
  if (data.method !== 'CASH' && data.denominationLines.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['denominationLines'],
      message: 'Solo un desembolso en efectivo se entrega en billetes.'
    });
  }
  if (data.method !== 'CASH' && data.cashSessionId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cashSessionId'],
      message: 'Solo un desembolso en efectivo sale de una caja.'
    });
  }
  const vistas = new Set<string>();
  for (const [indice, linea] of data.denominationLines.entries()) {
    if (vistas.has(linea.denominationId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['denominationLines', indice, 'denominationId'],
        message: 'Una denominación no puede repetirse en el desglose.'
      });
    }
    vistas.add(linea.denominationId);
  }
});

export const clientLoansQuerySchema = z.object({
  status: z.string().trim().max(40).regex(/^[A-Z_]*$/).default(''),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(100).default(20)
});

export const loanSimulationSchema = z.object({
  productId: uuid,
  principal: z.coerce.number().positive().max(1_000_000_000),
  // Opcional: sin ella se simula con la tasa del producto, que es lo que
  // hacían todas las simulaciones antes de existir los rangos.
  annualInterestRate: z.coerce.number().min(0).max(500).optional(),
  installmentCount: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(520),
  frequency: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY'])
}).strict();

/**
 * Cambio de tasa sobre un préstamo ya desembolsado.
 *
 * El motivo es obligatorio y largo a propósito: esto altera cuotas que el
 * cliente ya tiene comunicadas, y dentro de un año alguien tendrá que poder
 * leer por qué se hizo.
 */
export const interestRateChangeSchema = z.object({
  annualInterestRate: z.coerce.number().min(0).max(500),
  /** Desde cuándo rige. No puede ser anterior a la fecha operativa. */
  effectiveFrom: dateText,
  reason: reasonText(1000),
  idempotencyKey: uuid
}).strict();
