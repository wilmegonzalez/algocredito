import { z } from 'zod';

/**
 * Consulta del timeline.
 *
 * `limit` acota lo que se trae: la historia de un préstamo antiguo puede
 * ser larga y traerla entera no aporta nada a quien mira la ficha.
 */
export const timelineQuerySchema = z.object({
  limit: z.coerce.number().refine(Number.isInteger, 'Expected integer, received float').min(10).max(200).default(60)
}).strict();

export const timelineParamsSchema = z.object({
  entityKind: z.enum(['CLIENT', 'LOAN']),
  entityId: z.string().guid('Invalid uuid')
});
