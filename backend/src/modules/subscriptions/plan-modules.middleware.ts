import type { NextFunction, Request, Response } from 'express';
import { devSimulation } from './dev-subscription.service.js';
import { withTenant } from '../../core/database/database.js';
import type { AuthenticatedRequest } from '../../shared/types.js';
import { config } from '../../core/config/environment.js';
import { isReadOnlyRequest, optionalModuleFor } from './plan-limits.service.js';
import { cheapestPlanWithModule } from './plan-limits.repository.js';
import {
  currentEntitlement,
  isAlgoBackRegistrationTrial,
  recommendedExternalPlan
} from './algoback/algoback-catalog.repository.js';
import { entitlementAllowsWrites } from './algoback/algoback-catalog.service.js';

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
    const estado = await withTenant(auth.tenantId, async (client) => {
      const result = await client.query<{
        incluido: boolean;
        billingAuthority: 'LOCAL_LEGACY' | 'ALGOBACK';
        status: string;
      }>(
        `SELECT $2 = ANY(p.included_modules) AS incluido,
                s.billing_authority AS "billingAuthority",
                s.status
           FROM subscriptions s JOIN plans p ON p.id = s.plan_id
          WHERE s.tenant_id = $1`,
        [auth.tenantId, blocked.key]
      );
      const row = result.rows[0];
      const entitlement = row?.billingAuthority === 'ALGOBACK'
        ? await currentEntitlement(client, auth.tenantId)
        : null;
      // Prueba del registro sin contrato en AlgoBack: módulos de la prueba local.
      const pruebaDeRegistro = row?.billingAuthority === 'ALGOBACK' && !entitlement
        && await isAlgoBackRegistrationTrial(client, auth.tenantId, row.status);
      if (row?.billingAuthority === 'ALGOBACK' && !pruebaDeRegistro) {
        const incluido = entitlement?.enabledModules.includes(blocked.key) === true;
        return {
          incluido,
          entitlementWritable: Boolean(entitlement && entitlementAllowsWrites(entitlement)),
          requiredPlan: incluido ? null : await recommendedExternalPlan(client, {
            module: blocked.key
          })
        };
      }
      const simulation = devSimulation(auth.tenantId);
      const incluido = simulation ? simulation.modules.includes(blocked.key) : row?.incluido === true;
      // El plan que hace falta solo se busca cuando va a hacer falta decirlo.
      return {
        incluido,
        entitlementWritable: simulation ? simulation.status === 'ACTIVE' : true,
        requiredPlan: incluido
          ? null
          : await cheapestPlanWithModule(client, blocked.key)
      };
    });
    if (estado.incluido && estado.entitlementWritable) {
      next();
      return;
    }
    if (isReadOnlyRequest(req.method)) {
      // La lectura sigue, pero la respuesta lleva la marca: el cliente pinta
      // la pantalla en modo consulta sin tener que deducirlo de la sesión.
      if (!estado.incluido) {
        res.setHeader('X-Module-Read-Only', blocked.key);
      }
      next();
      return;
    }

    if (!estado.entitlementWritable) {
      res.status(503).json({
        code: 'ALGOBACK_ENTITLEMENT_UNAVAILABLE',
        message: 'No hay una confirmación vigente del plan para registrar cambios.'
      });
      return;
    }

    const plan = estado.requiredPlan;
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
