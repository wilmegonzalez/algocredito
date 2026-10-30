import { z } from 'zod';

export { paymentSchema } from '../../shared/http/request-helpers.js';
import { reasonText } from '../../shared/http/request-helpers.js';

/*
 * El motivo de una anulación es un motivo, no una nota.
 *
 * Estaba escrito a mano con `min(5)` y su propio mensaje, así que se quedó
 * fuera cuando el resto de los motivos bajó a tres. La base de datos ya
 * acepta tres —`payments_void_state_consistency`—, de modo que la API era el
 * único sitio que seguía pidiendo cinco: la pantalla rechazaba «Dup» o
 * «Error» sin que nada más lo exigiera.
 */
export const paymentVoidSchema = z.object({
  reason: reasonText(500)
}).strict();

/**
 * Entrada de la previsualización.
 *
 * Solo lo que hace falta para calcular la distribución: préstamo, monto y
 * tipo. Nada de clave de idempotencia, referencia ni método, porque
 * previsualizar no registra nada y puede repetirse mientras se teclea.
 */
export const paymentPreviewSchema = z.object({
  loanId: z.string().guid('Invalid uuid'),
  amount: z.coerce.number().positive().max(999_999_999),
  paymentType: z.enum(['INSTALLMENT', 'PRINCIPAL']).default('INSTALLMENT')
}).strict();
