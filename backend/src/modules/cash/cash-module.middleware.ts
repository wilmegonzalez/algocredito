import type { RequestHandler } from 'express';
import { authOf } from '../../shared/http/request-helpers.js';
import * as repository from './cash.repository.js';

/**
 * Caja es capacidad de empresa, no solo permiso RBAC.
 *
 * Métodos de pago, evidencia y resolución de jornada para Pagos siguen
 * disponibles: una empresa ambulante registra cobros manuales sin jornadas.
 * Todo flujo propio de Caja queda bloqueado también en API.
 */
const PAYMENT_SUPPORT_PATHS = [
  '/settings',
  '/payment-methods',
  '/sessions/eligible',
  '/evidence'
] as const;

export function isPaymentSupportPath(path: string): boolean {
  const normalized = path.startsWith('/cash/') ? path.slice(5) : path;
  return PAYMENT_SUPPORT_PATHS.some((allowed) => (
    normalized === allowed || normalized.startsWith(`${allowed}/`)
  ));
}

export const requireCashModuleEnabled: RequestHandler = async (req, res, next) => {
  if (isPaymentSupportPath(req.path)) {
    next();
    return;
  }
  try {
    const auth = authOf(req);
    const enabled = await repository.cashRepository.withTenant(
      auth.tenantId,
      (client) => repository.cashModuleEnabled(client, auth.tenantId)
    );
    if (!enabled) {
      res.status(409).json({
        code: 'CASH_MODULE_DISABLED',
        message: 'La empresa opera sin Caja. Registra el cobro desde Pagos.'
      });
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};
