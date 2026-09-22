import { Router } from 'express';
import {
  allowAnyPermission,
  allowPermission
} from '../../core/security/auth.middleware.js';
import * as controller from './business-officers.controller.js';

export const businessOfficersRouter = Router();

/**
 * Administración de la función operativa "Oficial de negocios".
 *
 * Consultar quién es elegible pide `portfolio.officers.view` o
 * `clients.assign`: quien asigna cartera necesita ver la lista. Nombrar,
 * retirar y transferir piden permisos propios, distintos de la elegibilidad
 * para recibirla.
 */
businessOfficersRouter.get(
  '/business-officers',
  allowAnyPermission('portfolio.officers.view', 'clients.assign'),
  controller.getEligibleOfficers
);
businessOfficersRouter.get(
  '/business-officers/transfers',
  allowAnyPermission('portfolio.officers.view', 'portfolio.officers.transfer'),
  controller.getTransfers
);
businessOfficersRouter.get(
  '/business-officers/backfill-review',
  allowPermission('portfolio.officers.manage'),
  controller.getBackfillReview
);
businessOfficersRouter.post(
  '/business-officers/backfill-review',
  allowPermission('portfolio.officers.manage'),
  controller.postBackfillReview
);
businessOfficersRouter.get(
  '/business-officers/:userId',
  allowAnyPermission('portfolio.officers.view', 'team.manage'),
  controller.getOfficerProfile
);
businessOfficersRouter.post(
  '/business-officers',
  allowPermission('portfolio.officers.manage'),
  controller.postOfficer
);
businessOfficersRouter.post(
  '/business-officers/:userId/withdrawal',
  allowPermission('portfolio.officers.manage'),
  controller.postOfficerWithdrawal
);
businessOfficersRouter.post(
  '/portfolio-transfers/preview',
  allowPermission('portfolio.officers.transfer'),
  controller.postTransferPreview
);
businessOfficersRouter.post(
  '/portfolio-transfers',
  allowPermission('portfolio.officers.transfer'),
  controller.postTransfer
);
businessOfficersRouter.get(
  '/portfolio-officer-history/:entityKind/:entityId',
  allowAnyPermission('portfolio.officers.view', 'clients.view'),
  controller.getEntityHistory
);
