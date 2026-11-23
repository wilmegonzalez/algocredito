import { z } from 'zod';
import {
  dateText,
  notesText,
  sensitiveReasonText,
  uuid
} from '../../shared/http/request-helpers.js';

const emptyToUndefined = (value: unknown) => (
  typeof value === 'string' && value.trim() === '' ? undefined : value
);

/*
 * Solo alimenta `notes`, que es una explicación, no un motivo. Se nombra por
 * lo que es para que no vuelva a confundirse con el umbral de los motivos.
 */
const findingNotes = notesText(1000);

export const findingListSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25),
  branchId: z.preprocess(emptyToUndefined, uuid.optional()),
  severity: z.enum(['', 'INFO', 'WARNING', 'CRITICAL']).default(''),
  reviewStatus: z.enum([
    '', 'PENDING_REVIEW', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'
  ]).default(''),
  findingType: z.string().trim().max(60).regex(/^[A-Z_]*$/).default(''),
  q: z.string().trim().max(80).default('')
}).strict();

/**
 * Revisar un hallazgo cambia su estado, nunca el importe de origen.
 *
 * `RESOLVED` exige la referencia del reverso o movimiento compensatorio que
 * lo corrigió: sin ella no se puede afirmar que quedó resuelto.
 */
export const findingReviewSchema = z.object({
  reviewStatus: z.enum([
    'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'
  ]),
  notes: findingNotes,
  resolutionReference: z.preprocess(emptyToUndefined, uuid.optional()),
  /**
   * Estado que la persona vio al decidir. Si otra persona lo cambió entre
   * tanto, se rechaza en vez de pisar su decisión. Opcional por compatibilidad.
   */
  expectedStatus: z.enum([
    'PENDING_REVIEW', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'
  ]).optional()
}).strict().superRefine((data, context) => {
  if (data.reviewStatus === 'RESOLVED' && !data.resolutionReference) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['resolutionReference'],
      message: 'Indica el reverso o movimiento compensatorio que lo corrigió.'
    });
  }
});

export const dayQuerySchema = z.object({
  operationalDate: z.preprocess(emptyToUndefined, dateText.optional())
}).strict();

export const dayCloseSchema = z.object({
  operationalDate: dateText,
  notes: z.string().trim().max(1000).optional(),
  /**
   * Cerrar con bloqueos pendientes exige decirlo de forma explícita: es una
   * decisión consciente, no un descuido.
   */
  acknowledgePending: z.boolean().default(false)
}).strict();

export const dayReopenSchema = z.object({
  operationalDate: dateText,
  // Reabrir una fecha cerrada es de alto riesgo: el mismo umbral que la
  // restricción `operational_day_reopen_state_067` de la base de datos.
  reason: sensitiveReasonText(1000)
}).strict();

export const dayHistorySchema = z.object({
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(90).default(30),
  rounds: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
  operationalDate: dateText.optional(),
  roundId: uuid.optional(),
  beforeRound: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(0).optional()
}).strict().refine(value => value.beforeRound === undefined || (value.rounds && !!value.operationalDate),
  { message: 'El cursor de rondas requiere fecha operativa y consulta histórica.' });

/** Nota de investigación: deja constancia sin cambiar el estado. */
export const findingNoteSchema = z.object({
  notes: findingNotes,
  expectedStatus: z.enum([
    'PENDING_REVIEW', 'UNDER_REVIEW', 'RESOLVED', 'ACCEPTED', 'FALSE_POSITIVE'
  ]).optional()
}).strict();

export const duplicatePaymentsSchema = z.object({
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25),
  windowMinutes: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(1440).default(30),
  from: z.preprocess(emptyToUndefined, dateText.optional()),
  to: z.preprocess(emptyToUndefined, dateText.optional())
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, {
  message: 'La fecha final no puede ser anterior a la inicial.', path: ['to']
});
