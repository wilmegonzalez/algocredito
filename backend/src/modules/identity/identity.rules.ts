import { z } from 'zod';

/** Identidad y conflictos de interés (161). */
export const RELATIONSHIPS = ['SELF', 'SPOUSE_PARTNER', 'PARENT', 'CHILD', 'SIBLING', 'OTHER_FAMILY',
  'BUSINESS_PARTNER', 'OTHER'] as const;
/** Revalidación máxima de una declaración: 13 meses; por defecto, 12. */
export const DECLARATION_DEFAULT_MONTHS = 12;
export const DECLARATION_MAX_MONTHS = 13;

const reason = z.string().trim().min(3, 'Indica un motivo de al menos 3 caracteres.').max(1000);

export const declarationSchema = z.object({
  statement: z.enum(['NO_RELEVANT_RELATIONSHIPS', 'HAS_RELATIONSHIPS']),
  relations: z.array(z.object({
    clientId: z.string().guid('Invalid uuid').optional().nullable().transform(value => value ?? null),
    relationship: z.enum(RELATIONSHIPS),
    description: z.string().trim().max(200).optional().nullable().transform(value => value || null)
  }).strict().refine(item => item.clientId !== null || (item.description ?? '').length >= 3,
    { message: 'Identifica al cliente o describe la relación.' })).max(50).default([]),
  validUntil: z.string().date().optional(),
  notes: z.string().trim().max(1000).optional().nullable().transform(value => value || null)
}).strict().superRefine((data, context) => {
  if (data.statement === 'NO_RELEVANT_RELATIONSHIPS' && data.relations.length) {
    context.addIssue({ code: 'custom', path: ['relations'], message: 'Una declaración sin relaciones no lleva relaciones.' });
  }
  if (data.statement === 'HAS_RELATIONSHIPS' && !data.relations.length) {
    context.addIssue({ code: 'custom', path: ['relations'], message: 'Indica al menos una relación.' });
  }
});

export const resolveLinkSchema = z.object({
  decision: z.enum(['CONFIRMED', 'DISMISSED', 'ENDED']),
  version: z.number().refine(Number.isInteger, 'Expected integer, received float').min(1),
  reason
}).strict();

export const createLinkSchema = z.object({
  userId: z.string().guid('Invalid uuid'),
  clientId: z.string().guid('Invalid uuid'),
  reason
}).strict();

export const reviewDeclarationSchema = z.object({
  decision: z.enum(['ACCEPTED', 'RETURNED']),
  reason
}).strict();

export const conflictListSchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'DISMISSED', 'ENDED']).optional()
}).strict();

/** Últimos 4 caracteres del documento: suficiente para investigar, sin exponerlo. */
export function maskDocument(value: string | null): string | null {
  if (!value) return null;
  return value.length <= 4 ? '••••' : `•••${value.slice(-4)}`;
}

export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, day));
  if (target.getUTCDate() !== day) target.setUTCDate(0);
  return target.toISOString().slice(0, 10);
}
