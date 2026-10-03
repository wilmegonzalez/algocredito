import type { NextFunction, Request, Response } from 'express';
import { withTenant } from '../../core/database/database.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import { config } from '../../core/config/environment.js';
import { isReadOnlyRequest, optionalModuleFor } from './plan-limits.service.js';
import { cheapestPlanWithModule } from './plan-limits.repository.js';
import { recommendedExternalPlan } from './algoback/algoback-catalog.repository.js';
import { getEffectiveEntitlements } from './effective-entitlements.service.js';
import { assertFeature, canUseFeature } from './effective-entitlements.policy.js';
import type { EffectiveEntitlements } from '../../shared/entitlements.contract.js';

/**
 * Cierra la escritura en los módulos que el plan contratado no incluye.
 *
 * Se consulta la suscripción solo cuando la ruta pertenece a uno de esos
 * módulos: el resto de la API no paga nada por esta comprobación.
 *
 * **Deja pasar las lecturas.** Antes cerraba también la consulta, con el
 * argumento de que un módulo a medias es peor de explicar que uno ausente.
 * En la práctica pasaba lo contrario: la empresa veía un candado, no podía
 * mirar nada detrás y tenía que decidir si pagar sin haber visto qué compra.
 * Ahora entra, recorre la pantalla con sus propios datos y encuentra ahí
 * mismo qué plan lo activa; lo único que no puede es cambiar nada.
 *
 * La distinción es por método HTTP, no por ruta. Una ruta nueva del módulo
 * queda cubierta sin que nadie tenga que acordarse de añadirla, y un GET que
 * escribiera estaría mal por razones que no tienen que ver con el plan.
 */
export async function blockModulesOutsidePlan(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!config.DEPLOYMENT.subscriptionsEnabled) {
    next();
    return;
  }
  const blocked = optionalModuleFor(req.path);
  if (!blocked) {
    next();
    return;
  }

  try {
    const auth = (req as AuthenticatedRequest).auth;
    const entitlements: EffectiveEntitlements = res.locals?.effectiveEntitlements
      ?? await withTenant(auth.tenantId, client => getEffectiveEntitlements(client, auth.tenantId));
    const incluido = canUseFeature(entitlements, blocked.key);
    if (incluido && entitlements.canWrite) {
      next();
      return;
    }
    if (isReadOnlyRequest(req.method)) {
      // La lectura sigue, pero la respuesta lleva la marca: el cliente pinta
      // la pantalla en modo consulta sin tener que deducirlo de la sesión.
      if (!incluido) {
        res.setHeader('X-Module-Read-Only', blocked.key);
      }
      next();
      return;
    }

    try { assertFeature(entitlements, blocked.key); }
    catch (error) {
      if ((error as {code?: string}).code !== 'MODULE_NOT_IN_PLAN') { next(error); return; }
    }

    const plan = await withTenant(auth.tenantId, client =>
      entitlements.source === 'ALGOBACK_SUBSCRIPTION'
        ? recommendedExternalPlan(client, { module: blocked.key })
        : cheapestPlanWithModule(client, blocked.key));
    res.status(402).json({
      code: 'MODULE_NOT_IN_PLAN',
      module: blocked.key,
      requiredPlan: plan,
      message: plan
        ? `${blocked.label} está incluido a partir del plan ${plan.name}. `
          + 'Puedes consultarlo, pero para registrar cambios necesitas ese plan.'
        : `${blocked.label} no está incluido en tu plan actual. `
          + 'Puedes consultarlo, pero para registrar cambios necesitas un plan '
          + 'que lo incluya.'
    });
  } catch (error) {
    next(error);
  }
}
