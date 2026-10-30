import { z } from 'zod';
import {
  dateText,
  money,
  optionalText,
  reasonText,
  uuid
} from '../../shared/http/request-helpers.js';
import { embeddedGeolocationCaptureSchema } from '../geolocation/geolocation.schemas.js';

export const delinquencyQuerySchema = z.object({
  status: z.enum(['', 'UPCOMING', 'OVERDUE', 'TODAY']).default(''),
  loanId: uuid.optional(),
  /**
   * Texto libre: nombre del cliente, número de préstamo o teléfono. Se
   * resuelve en PostgreSQL, sobre el portafolio entero, no sobre la página
   * que ya se bajó: buscar solo en lo cargado escondería justo al moroso que
   * se está buscando cuando cae en la página tres.
   */
  search: z.string().trim().max(120).default(''),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();

export const collectionActionSchema = z.object({
  actionType: z.enum(['CALL', 'VISIT', 'COMMENT', 'MESSAGE', 'OTHER']),
  outcome: z.string().trim().min(2).max(80),
  notes: optionalText(2000),
  nextFollowUpDate: z.union([dateText, z.literal(''), z.null()]).optional(),
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  evidenceIds: z.array(uuid).max(20).default([]),
  deviceId: optionalText(120),
  offlineId: uuid.optional(),
  location: embeddedGeolocationCaptureSchema.optional()
}).strict().superRefine((data, context) => {
  if ((data.latitude == null) !== (data.longitude == null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['latitude'],
      message: 'Latitud y longitud deben enviarse juntas.'
    });
  }
  if (data.location && data.actionType !== 'VISIT') {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['location'],
      message: 'La captura de ubicación solo corresponde a una visita.'
    });
  }
});

export const paymentPromiseSchema = z.object({
  promisedAmount: money,
  promisedDate: dateText,
  notes: optionalText(1000)
}).strict();

export const paymentAgreementSchema = z.object({
  terms: z.record(z.string(), z.unknown()),
  signedDocumentId: z.union([uuid, z.null()]).optional()
}).strict();

/**
 * Condonación de mora sobre una cuota.
 *
 * El motivo es obligatorio y largo a propósito: perdonar dinero es una
 * decisión que alguien tendrá que poder justificar dentro de un año.
 */
export const lateFeeWaiverSchema = z.object({
  installmentId: uuid,
  amount: money,
  reason: reasonText(1000),
  idempotencyKey: uuid
}).strict();

/** Filtros del banco de trabajo de mora. */
export const lateFeeQuerySchema = z.object({
  loanId: uuid.optional()
}).strict();

export const lateFeeWaiverListSchema = z.object({
  loanId: uuid.optional(),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(5).max(100).default(20)
}).strict();
