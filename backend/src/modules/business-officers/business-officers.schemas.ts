import { z } from 'zod';
import { optionalDateText, uuid, reasonText } from '../../shared/http/request-helpers.js';

/**
 * Contratos de entrada de la función operativa "Oficial de negocios".
 *
 * El motivo es obligatorio en todo cambio de responsabilidad: una cartera
 * que cambia de dueño sin explicación no se puede auditar después.
 */

const reason = reasonText(1000);

export const officerQuerySchema = z.object({
  branchId: uuid.optional()
});

export const assignOfficerSchema = z.object({
  userId: uuid,
  reason,
  effectiveFrom: optionalDateText,
  effectiveUntil: optionalDateText
});

export const withdrawOfficerSchema = z.object({
  reason
});

/**
 * Transferencia de cartera.
 *
 * `ALL` mueve toda la cartera viva; `BRANCH` la acota a unas sucursales;
 * `SELECTION` mueve solo los expedientes elegidos. En los tres casos es una
 * sola transacción: o se mueve todo lo seleccionado o no se mueve nada.
 */
export const portfolioTransferSchema = z.object({
  sourceUserId: uuid,
  targetUserId: uuid,
  scope: z.enum(['ALL', 'BRANCH', 'SELECTION']).default('ALL'),
  branchIds: z.array(uuid).max(200).optional(),
  clientIds: z.array(uuid).max(1000).optional(),
  loanIds: z.array(uuid).max(1000).optional(),
  reason,
  idempotencyKey: z.string().trim().min(8).max(120)
}).superRefine((data, context) => {
  if (data.sourceUserId === data.targetUserId) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['targetUserId'],
      message: 'El oficial de destino debe ser distinto del de origen.'
    });
  }
  if (data.scope === 'BRANCH' && !data.branchIds?.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['branchIds'],
      message: 'Indica al menos una sucursal para transferir por sucursal.'
    });
  }
  if (
    data.scope === 'SELECTION'
    && !data.clientIds?.length
    && !data.loanIds?.length
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['clientIds'],
      message: 'Selecciona al menos un cliente o préstamo para transferir.'
    });
  }
});

export const transferPreviewSchema = z.object({
  sourceUserId: uuid,
  targetUserId: uuid.optional(),
  scope: z.enum(['ALL', 'BRANCH', 'SELECTION']).default('ALL'),
  branchIds: z.array(uuid).max(200).optional(),
  clientIds: z.array(uuid).max(1000).optional(),
  loanIds: z.array(uuid).max(1000).optional()
});

export const backfillReviewSchema = z.object({
  userId: uuid,
  resolution: z.enum(['APPROVED', 'DISMISSED']),
  notes: z.string().trim().max(1000).optional()
});

export const historyQuerySchema = z.object({
  entityKind: z.enum(['CLIENT', 'LOAN'])
});
