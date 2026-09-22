import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './reconciliation.controller.js';

export const reconciliationRouter = Router();

reconciliationRouter.get(
  '/reconciliation/findings',
  allowPermission('reconciliation.view'),
  controller.getFindings
);
reconciliationRouter.post(
  '/reconciliation/detect',
  allowPermission('reconciliation.run'),
  controller.postDetection
);
reconciliationRouter.post(
  '/reconciliation/findings/:findingId/review',
  allowPermission('reconciliation.review'),
  controller.postFindingReview
);

reconciliationRouter.get(
  '/operational-day',
  allowPermission('reconciliation.view'),
  controller.getOperationalDay
);
reconciliationRouter.get(
  '/operational-day/history',
  allowPermission('reconciliation.view'),
  controller.getOperationalDayHistory
);
reconciliationRouter.post(
  '/operational-day/close',
  allowPermission('operational-day.close'),
  controller.postOperationalDayClose
);
// Reabrir una fecha ya reportada es sensible: permiso propio, motivo
// obligatorio y auditoría.
reconciliationRouter.post(
  '/operational-day/reopen',
  allowPermission('operational-day.reopen'),
  controller.postOperationalDayReopen
);
