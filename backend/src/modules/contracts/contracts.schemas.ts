import { z } from 'zod';
import {
  reasonText,
  sensitiveReasonText
} from '../../shared/http/request-helpers.js';

export const contractSignatureSchema = z.object({
  signedByName: z.string().trim().min(3).max(180),
  method: z.enum(['PHYSICAL', 'ELECTRONIC', 'BIOMETRIC', 'OTHER']),
  reason: reasonText(500)
}).strict();

/**
 * Rechazo de firma.
 *
 * El motivo es obligatorio y no admite el texto vacío: un rechazo sin motivo
 * no se puede auditar ni explicar al cliente meses después. Es lo único que
 * distingue «no se firmó» de «no sabemos qué pasó».
 */
export const contractRejectionSchema = z.object({
  reason: sensitiveReasonText(1000)
}).strict();

/**
 * Plazo para firmar. Se acepta el vacío para quitarlo: un contrato sin plazo
 * es válido y es como se comportaban todos antes de la 091.
 */
export const signatureDueSchema = z.object({
  signatureDueOn: z.union([
    z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
    z.null()
  ]),
  reason: reasonText(500)
}).strict();

export const contractTemplateSchema = z.object({
  name: z.string().trim().min(3).max(140),
  templateBody: z.string().trim().min(20).max(30_000),
  reason: reasonText(500)
}).strict();

export const contractArchiveSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const supportingDocumentHeadersSchema = z.object({
  documentType: z.enum(['ADDENDUM', 'ADDITIONAL']),
  title: z.string().trim().min(3).max(180),
  requirementCode: z.union([
    z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,60}$/),
    z.literal(''),
    z.null()
  ]).optional(),
  signatureStatus: z.enum(['NOT_APPLICABLE', 'PENDING', 'SIGNED'])
    .default('NOT_APPLICABLE')
});
