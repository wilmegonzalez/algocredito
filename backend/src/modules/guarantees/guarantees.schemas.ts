import { hasAtMostTwoDecimals } from '../../shared/money.js';
import { z } from 'zod';
import {
  money,
  optionalText,
  personName,
  phoneNumber,
  uuid,
  notesText,
  reasonText
} from '../../shared/http/request-helpers.js';
import { embeddedGeolocationCaptureSchema } from '../geolocation/geolocation.schemas.js';

const contactFields = {
  phone: phoneNumber,
  email: z.string().trim().email().max(254).optional().nullable(),
  address: optionalText(500),
  occupation: optionalText(160)
};

export const guarantorSchema = z.object({
  firstName: personName,
  lastName: personName,
  documentType: z.enum(['CEDULA', 'PASSPORT', 'OTHER']),
  documentNumber: z.string().trim().min(3).max(80),
  issuingCountry: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/)
    .optional().nullable(),
  ...contactFields,
  monthlyIncome: z.union([money, z.null()]).optional()
}).strict().superRefine((data, context) => {
  if (data.documentType === 'PASSPORT' && !data.issuingCountry) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['issuingCountry'],
      message: 'País emisor obligatorio para pasaporte.'
    });
  }
});

/** K4-B (FC-5): aval corporativo. La empresa garante es un cliente empresa con su propio expediente. */
export const companyGuarantorSchema = z.object({ companyClientId: uuid }).strict();

export const guarantorContactSchema = z.object(contactFields).strict();

const relatedPage = {
  kind: z.enum(['GUARANTOR', 'COLLATERAL']),
  page: z.coerce.number().int().min(1).max(10000).default(1)
};
export const guaranteeOptionsSchema = z.object({
  ...relatedPage, search: z.string().trim().max(100).default('')
}).strict();
export const clientGuaranteesQuery = z.object({ page: relatedPage.page }).strict();
export const guaranteeObligationsSchema = z.object({ ...relatedPage, targetId: uuid }).strict();

export const guarantorLinkSchema = z.object({
  relationshipToClient: z.string().trim().min(2).max(120),
  conditions: z.record(z.string(), z.unknown()).default({}),
  requiredByProduct: z.boolean().default(false)
}).strict();

export const collateralSchema = z.object({
  guarantorId: z.union([uuid, z.null()]).optional(),
  assetType: z.string().trim().min(2).max(80),
  description: notesText(1000),
  estimatedValue: z.coerce.number().min(0).max(999_999_999)
    .refine(hasAtMostTwoDecimals, 'El monto puede tener como máximo dos decimales.'),
  ownerName: z.string().trim().min(2).max(180),
  // K4-B (FC-5): el bien puede pertenecer a una empresa cliente; su poder GUARANTEE_GRANT lo valida.
  ownerClientId: z.union([uuid, z.null()]).optional(),
  ownershipReference: optionalText(200),
  location: embeddedGeolocationCaptureSchema.optional()
}).strict();

export const collateralLinkSchema = z.object({
  conditions: z.record(z.string(), z.unknown()).default({}),
  requiredByProduct: z.boolean().default(false)
}).strict();

export const validationSchema = z.object({
  status: z.enum(['VALIDATED', 'REJECTED']),
  notes: notesText(1000)
}).strict();

export const archiveSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const guaranteeDocumentHeadersSchema = z.object({
  targetType: z.enum(['GUARANTOR', 'COLLATERAL']),
  targetId: uuid,
  documentType: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,60}$/),
  title: z.string().trim().min(2).max(180)
}).strict();
