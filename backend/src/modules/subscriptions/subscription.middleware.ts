import { accountExitRequestAllowed } from '../accounts/account-license.js';
import { commercialAccess } from '../accounts/account-gates.js';
import type { NextFunction, Request, Response } from 'express';
import { withTenant } from '../../core/database/database.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import { refreshSubscriptionAccess } from './subscription-policy.service.js';
import { getEffectiveEntitlements } from './effective-entitlements.service.js';
import { config } from '../../core/config/environment.js';
import { AlgoBackEntitlementService } from './algoback/algoback-catalog.service.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function requireWritableSubscription(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!config.DEPLOYMENT.subscriptionsEnabled) {
    next();
    return;
  }
  if (READ_METHODS.has(req.method)) {
    next();
    return;
  }
  if (
    req.path === '/notifications/read-all'
    || /^\/notifications\/[0-9a-f-]{36}\/open$/i.test(req.path)
  ) {
    next();
    return;
  }

  // La activación de un plan debe seguir disponible cuando se conecte la pasarela.
  if (
    req.path.startsWith('/subscription/checkout')
    || req.path === '/subscription/dev-simulation'
    || req.path.startsWith('/subscription/purchase-intents')
    || req.path.startsWith('/subscription/store-purchases')
    // Una suscripción suspendida o vencida tiene que poder repararse. Estas
    // rutas conservan `subscription.manage` y sus validaciones de autoridad;
    // solo quedan fuera del guard que precisamente las haría inaccesibles.
    || req.path === '/subscription/billing/payment-session'
    || req.path === '/subscription/billing/reconcile'
    || req.path === '/subscription/billing/plan'
    || req.path === '/subscription/billing/charge-first'
    || req.path === '/subscription/billing/plan/resume'
    || req.path === '/subscription/billing/plan/cancel'
    // Refrescar el catálogo de venta no escribe nada del tenant, y una
    // empresa suspendida necesita ver los planes vigentes para reactivarse.
    || req.path === '/subscription/plans/refresh'
  ) {
    next();
    return;
  }

  try {
    const auth = (req as AuthenticatedRequest).auth;
    if (config.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK') {
      // La red ocurre antes de abrir la transacción que toma los locks de negocio.
      await new AlgoBackEntitlementService().refreshIfNeeded(
        auth.tenantId,
        String(res.locals.requestId ?? '') || undefined
      );
    }
    // Solo hace falta saber si se puede escribir; los usos completos se
    // consultan únicamente para explicar un bloqueo.
    const writable = await withTenant(auth.tenantId, (client) =>
      getEffectiveEntitlements(client, auth.tenantId)
    );
    res.locals.effectiveEntitlements = writable;
    if (writable.canWrite || (commercialAccess(writable, 'RETURN').available
      && await withTenant(auth.tenantId, c => accountExitRequestAllowed(c, auth.tenantId, req)))) {
      next();
      return;
    }
    const subscription = await withTenant(auth.tenantId, (client) =>
      refreshSubscriptionAccess(client, auth.tenantId)
    );

    res.status(402).json({
      code: 'SUBSCRIPTION_READ_ONLY',
      message: subscription?.readOnlyReason === 'TRIAL_EXPIRED'
        ? 'El período de prueba finalizó. Puedes consultar la información, pero necesitas un plan activo para realizar cambios.'
        : 'La suscripción no está activa. Puedes consultar la información, pero necesitas un plan activo para realizar cambios.',
      subscription
    });
  } catch (error) {
    next(error);
  }
}
