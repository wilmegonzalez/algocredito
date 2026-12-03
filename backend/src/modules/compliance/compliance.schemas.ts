import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa una fecha con formato AAAA-MM-DD.');
const text = (min: number, max: number) => z.string().trim().min(min).max(max)
  .refine((value) => !value.includes('\0'), 'El texto contiene caracteres no permitidos.');
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,40}$/);

export const proposeProfileSchema = z.object({
  jurisdiction: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Indica el país con su código de dos letras.'),
  institutionType: code,
  supervisorCode: code.nullish(),
  supervisorName: text(2, 160).nullish(),
  obligatedStatus: z.enum(['OBLIGATED', 'NOT_OBLIGATED', 'UNDETERMINED']),
  legalBasis: text(10, 4000),
  effectiveFrom: isoDate,
  effectiveUntil: isoDate.nullish(),
  expectedVersion: z.number().int().min(0),
  idempotencyKey: z.string().uuid()
}).strict();

export const decisionSchema = z.object({
  reason: text(3, 2000),
  expectedVersion: z.number().int().min(1).optional()
}).strict();

export const proposeDesignationSchema = z.object({
  userId: z.string().uuid(),
  designationRole: z.enum(['PRINCIPAL', 'ALTERNATE']),
  basis: text(10, 2000),
  validFrom: isoDate,
  validUntil: isoDate.nullish(),
  idempotencyKey: z.string().uuid()
}).strict();

export const createPolicySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, 'El código admite letras, números y guiones.'),
  category: z.enum(['PROGRAM', 'DUE_DILIGENCE', 'RISK', 'SANCTIONS', 'REPORTING', 'TRAINING', 'RETENTION', 'GOVERNANCE', 'OTHER']),
  title: text(3, 180),
  summary: text(3, 1000),
  content: text(10, 100000),
  effectiveFrom: isoDate,
  reviewDueOn: isoDate.nullish(),
  idempotencyKey: z.string().uuid()
}).strict();

export const draftPolicySchema = z.object({
  title: text(3, 180),
  summary: text(3, 1000),
  content: text(10, 100000),
  effectiveFrom: isoDate,
  reviewDueOn: isoDate.nullish(),
  expectedVersion: z.number().int().min(1),
  idempotencyKey: z.string().uuid()
}).strict();

export const evidenceTargetSchema = z.enum(['PROFILE', 'DESIGNATION', 'POLICY_VERSION', 'KYC_INCOME','KYC_FUNDS','KYC_ACTIVITY','KYC_DUE_DILIGENCE','INVESTIGATION','PROGRAM_ITEM']);

export const eventsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25)
}).strict();
