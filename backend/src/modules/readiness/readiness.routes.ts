import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './readiness.controller.js';

export const readinessRouter = Router();

/**
 * El asistente de configuración lo consulta cualquiera que administre la
 * empresa; el checklist de producción y el sello de configuración terminada
 * son del propietario, porque deciden cuándo el sistema queda operativo.
 */
readinessRouter.get(
  '/readiness/setup',
  allowPermission('organization.view'),
  controller.getSetupStatus
);
readinessRouter.get(
  '/readiness/production',
  allowPermission('organization.manage'),
  controller.getProductionStatus
);
readinessRouter.post(
  '/readiness/setup/complete',
  allowPermission('organization.manage'),
  controller.postSetupCompletion
);
