import { z } from 'zod';
import {partialWithoutDefaults} from '../../shared/zod-compat.js';
import { reasonText } from '../../shared/http/request-helpers.js';

const optionalText = (max: number) => z.union([
  z.string().trim().max(max),
  z.literal(''),
  z.null()
]).transform((value) => value || null);

const timezone = z.string().trim().min(1).max(80).refine((value) => {
  try {
    new Intl.DateTimeFormat('es', { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}, 'Selecciona una zona horaria válida.');

/**
 * Las coordenadas son opcionales: el alta de sucursal no las captura (la
 * ubicación se administra en el módulo de geolocalización). Omitirlas equivale
 * a dejarlas vacías, y siguen validándose en pareja.
 */
const coordinate = (minimum: number, maximum: number) => z.union([
  z.literal('').transform(() => null),
  z.null(),
  z.coerce.number().min(minimum).max(maximum)
]).optional().transform((value) => value ?? null);

const branchShape = {
  code: z.string().trim().toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{1,39}$/),
  name: z.string().trim().min(2).max(140),
  description: optionalText(500),
  phone: optionalText(40),
  email: z.union([
    z.string().trim().email().max(254),
    z.literal('').transform(() => null),
    z.null()
  ]),
  address: optionalText(500),
  province: optionalText(120),
  municipality: optionalText(120),
  sector: optionalText(160),
  latitude: coordinate(-90, 90),
  longitude: coordinate(-180, 180),
  /**
   * La sucursal define la moneda con la que opera. Sus cajas y su bóveda la
   * heredan, así que nadie la elige suelta al asignar un usuario. Omitirla en
   * el alta la hereda de la empresa.
   */
  currency: z.string().trim().toUpperCase()
    .regex(/^[A-Z]{3}$/, 'La moneda debe usar un código de tres letras.')
    .optional(),
  timezone
};

export const createBranchSchema = z.object(branchShape).strict()
  .superRefine((data, context) => {
    if ((data.latitude === null) !== (data.longitude === null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['latitude'],
        message: 'Indica latitud y longitud juntas.'
      });
    }
  });

export const updateBranchSchema = partialWithoutDefaults(z.object(branchShape)).strict()
  .superRefine((data, context) => {
    if (
      ('latitude' in data || 'longitude' in data)
      && (('latitude' in data) !== ('longitude' in data))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['latitude'],
        message: 'Envía latitud y longitud juntas.'
      });
    }
    if (
      'latitude' in data
      && 'longitude' in data
      && ((data.latitude === null) !== (data.longitude === null))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['latitude'],
        message: 'Indica latitud y longitud juntas.'
      });
    }
  });

export const branchStatusSchema = z.object({
  action: z.enum(['ACTIVATE', 'DEACTIVATE', 'ARCHIVE']),
  reason: reasonText(1000)
}).strict();

export const branchMainSchema = z.object({
  reason: reasonText(1000)
}).strict();

export const branchAssignmentsSchema = z.object({
  branchIds: z.array(z.string().guid('Invalid uuid')).min(1).max(100)
    .transform((ids) => [...new Set(ids)]),
  primaryBranchId: z.string().guid('Invalid uuid'),
  reason: reasonText(1000)
}).strict().superRefine((data, context) => {
  if (!data.branchIds.includes(data.primaryBranchId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['primaryBranchId'],
      message: 'La sucursal principal debe estar incluida en la asignación.'
    });
  }
});

export const branchTransferSchema = z.object({
  newBranchId: z.string().guid('Invalid uuid'),
  reason: reasonText(1000)
}).strict();

export const branchListSchema = z.object({
  includeArchived: z.enum(['true', 'false']).catch('false')
    .transform((value) => value === 'true'),
  page: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).default(1),
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(1).max(100).default(50)
});
