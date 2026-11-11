import { z } from 'zod';
import { dateText, uuid } from '../../shared/http/request-helpers.js';

/** Conflictos de C-07 que los datos permiten detectar de forma fiable. C-07g no: es autoridad de un solo paso. */
export const SOD_CONTROLS = ['C07A', 'C07B', 'C07C', 'C07D', 'C07E', 'C07F', 'C07H', 'C07I'] as const;
export type SodControl = typeof SOD_CONTROLS[number];
export const SOD_CLASSIFICATIONS = ['SAME_PERSON', 'SEPARATED', 'INSUFFICIENT'] as const;
export type SodClassification = typeof SOD_CLASSIFICATIONS[number];

/** Rango máximo: el informe recorre las operaciones del período en el servidor. */
export const SOD_MAX_RANGE_DAYS = 366;
/** Exportación: se rechaza en vez de recortar en silencio. */
export const SOD_EXPORT_MAX_ROWS = 20_000;

const list = <T extends string>(values: readonly [T, ...T[]]) => z.preprocess(
  (value) => typeof value === 'string' ? value.split(',').map((item) => item.trim()).filter(Boolean) : value,
  z.array(z.enum(values)).max(values.length).optional()
);

export const sodQuerySchema = z.object({
  from: dateText,
  to: dateText,
  controls: list(SOD_CONTROLS as unknown as [SodControl, ...SodControl[]]),
  classification: z.enum(SOD_CLASSIFICATIONS).optional(),
  branchId: uuid.optional(),
  actorId: uuid.optional(),
  search: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25)
}).strict().superRefine((data, context) => {
  for (const key of ['from', 'to'] as const) {
    const parsed = new Date(`${data[key]}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== data[key]) {
      context.addIssue({ code: 'custom', path: [key], message: 'Fecha no válida.' });
      return;
    }
  }
  const days = (Date.parse(`${data.to}T00:00:00Z`) - Date.parse(`${data.from}T00:00:00Z`)) / 86_400_000;
  if (!Number.isFinite(days) || days < 0) {
    context.addIssue({ code: 'custom', path: ['to'], message: 'La fecha final no puede ser anterior a la inicial.' });
  } else if (days > SOD_MAX_RANGE_DAYS) {
    context.addIssue({ code: 'custom', path: ['to'], message: `El período no puede superar ${SOD_MAX_RANGE_DAYS} días.` });
  }
});
export type SodQuery = z.infer<typeof sodQuerySchema>;
