import { z } from 'zod';
import { dateText } from '../../shared/http/request-helpers.js';

export const documentSideSchema = z.enum(['FRONT', 'BACK']);

export const documentUploadMetadataSchema = z.object({
  documentType: z.enum(['CEDULA', 'PASSPORT']),
  issuingCountry: z.union([
    z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
    z.literal('')
  ]).default(''),
  expiresOn: z.union([dateText, z.literal('')]).default('')
}).strict().superRefine((data, context) => {
  if (data.documentType === 'PASSPORT' && !data.issuingCountry) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['issuingCountry'],
      message: 'El pasaporte requiere país emisor.'
    });
  }
});

export const documentListSchema = z.object({
  includeHistory: z.enum(['true', 'false']).default('false')
});
