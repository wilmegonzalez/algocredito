import {dateTimeText} from '../../shared/zod-compat.js';
import { z } from 'zod';
import { notesText, reasonText } from '../../shared/http/request-helpers.js';
import { booleanQueryFlag } from '../../shared/http/query-flags.js';

const uuid = z.string().guid('Invalid uuid');
const optionalUuid = z.preprocess(
  (value) => value === '' || value == null ? undefined : value,
  uuid.optional()
);
const optionalText = (max: number) => z.preprocess(
  (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
  z.string().trim().max(max).optional()
);
const optionalLocationLabel = z.preprocess(
  (value) => typeof value === 'string' && value.trim() === '' ? undefined : value,
  z.string().trim().min(2).max(120).optional()
);

export const subjectTypes = ['CLIENT', 'COLLATERAL', 'COLLECTION_ACTION'] as const;
export const locationTypes = [
  'PRIMARY_ADDRESS',
  'WORK_ADDRESS',
  'GUARANTEE',
  'VEHICLE',
  'COLLECTION_VISIT',
  'DOCUMENT_DELIVERY',
  'IN_PERSON_VERIFICATION'
] as const;
export const locationSources = [
  'BROWSER_GEOLOCATION',
  'MOBILE_GPS',
  'MANUAL_COORDINATES',
  'IMPORTED'
] as const;
export const verificationStatuses = [
  'RECORDED_BY_USER',
  'CAPTURED_DURING_VISIT',
  'PENDING_VERIFICATION',
  'VERIFIED_IN_PERSON',
  'INCONSISTENT',
  'REQUIRES_REVIEW'
] as const;

export const geolocationSettingsSchema = z.object({
  isEnabled: z.boolean(),
  purpose: z.string().trim().min(10).max(1000),
  retentionDays: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(3650),
  warnAccuracyMeters: z.coerce.number().positive().max(100_000),
  rejectAccuracyMeters: z.coerce.number().positive().max(100_000),
  requireConsent: z.boolean(),
  mapProvider: z.enum(['NONE', 'OPENSTREETMAP', 'CUSTOM']),
  geocodingProvider: z.enum(['NONE', 'NOMINATIM', 'CUSTOM'])
}).strict().superRefine((value, context) => {
  if (value.rejectAccuracyMeters < value.warnAccuracyMeters) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['rejectAccuracyMeters'],
      message: 'El límite de rechazo debe ser igual o mayor que el límite de advertencia.'
    });
  }
});

const captureFields = z.object({
  subjectType: z.enum(subjectTypes),
  clientId: uuid,
  loanId: optionalUuid,
  collateralId: optionalUuid,
  collectionActionId: optionalUuid,
  locationType: z.enum(locationTypes),
  locationLabel: optionalLocationLabel,
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  accuracyMeters: z.coerce.number().positive().max(100_000),
  capturedAt: dateTimeText({ offset: true }),
  source: z.enum(locationSources),
  writtenAddress: optionalText(500),
  province: optionalText(160),
  municipality: optionalText(160),
  sector: optionalText(160),
  consentObtained: z.boolean().default(false),
  consentBasis: optionalText(500),
  observations: optionalText(2000),
  evidenceIds: z.array(uuid).max(20).default([]),
  offlineId: optionalUuid
}).strict();

export const embeddedGeolocationCaptureSchema = captureFields.pick({
  locationType: true,
  locationLabel: true,
  latitude: true,
  longitude: true,
  accuracyMeters: true,
  capturedAt: true,
  source: true,
  writtenAddress: true,
  province: true,
  municipality: true,
  sector: true,
  consentObtained: true,
  consentBasis: true,
  observations: true,
  evidenceIds: true,
  offlineId: true
});

function validateSubject(
  value: z.infer<typeof captureFields>,
  context: z.RefinementCtx
): void {
  if (value.subjectType === 'CLIENT' && (value.collateralId || value.collectionActionId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['subjectType'],
      message: 'Una ubicación del cliente no puede apuntar a una garantía o visita.'
    });
  }
  if (value.subjectType === 'COLLATERAL' && (!value.collateralId || value.collectionActionId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['collateralId'],
      message: 'Selecciona la garantía correspondiente.'
    });
  }
  if (
    value.subjectType === 'COLLECTION_ACTION'
    && (!value.collectionActionId || value.collateralId)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['collectionActionId'],
      message: 'Selecciona la visita de cobranza correspondiente.'
    });
  }
  if (
    value.subjectType === 'COLLATERAL'
    && !['GUARANTEE', 'VEHICLE'].includes(value.locationType)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['locationType'],
      message: 'El tipo de ubicación no corresponde a una garantía.'
    });
  }
  if (
    value.subjectType === 'COLLECTION_ACTION'
    && ![
      'COLLECTION_VISIT',
      'DOCUMENT_DELIVERY',
      'IN_PERSON_VERIFICATION'
    ].includes(value.locationType)
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['locationType'],
      message: 'El tipo de ubicación no corresponde a una visita.'
    });
  }
  if (value.consentObtained && !value.consentBasis) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['consentBasis'],
      message: 'Describe el consentimiento obtenido.'
    });
  }
}

export const geolocationCaptureSchema = captureFields.superRefine(validateSubject);

export const geolocationCorrectionSchema = captureFields.extend({
  reason: reasonText(1000)
}).strict().superRefine(validateSubject);

export const geolocationVerificationSchema = z.object({
  status: z.enum([
    'PENDING_VERIFICATION',
    'VERIFIED_IN_PERSON',
    'INCONSISTENT',
    'REQUIRES_REVIEW'
  ]),
  notes: notesText(2000)
}).strict();

export const geolocationListSchema = z.object({
  clientId: optionalUuid,
  loanId: optionalUuid,
  locationType: z.preprocess(
    (value) => value === '' || value == null ? undefined : value,
    z.enum(locationTypes).optional()
  ),
  verificationStatus: z.preprocess(
    (value) => value === '' || value == null ? undefined : value,
    z.enum(verificationStatuses).optional()
  ),
  province: optionalText(160),
  municipality: optionalText(160),
  sector: optionalText(160),
  currentOnly: booleanQueryFlag(true),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100_000).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(100).default(25)
}).strict();

export type GeolocationCaptureInput = z.infer<typeof geolocationCaptureSchema>;
export type GeolocationCorrectionInput = z.infer<typeof geolocationCorrectionSchema>;
export type GeolocationListInput = z.infer<typeof geolocationListSchema>;
