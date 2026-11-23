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
reconciliationRouter.get(
  '/reconciliation/duplicate-payments',
  allowPermission('reconciliation.view'),
  controller.getDuplicatePayments
);
reconciliationRouter.get(
  '/reconciliation/findings/:findingId',
  allowPermission('reconciliation.view'),
  controller.getFinding
);
// Investigar deja constancia sin cambiar estado ni importes.
reconciliationRouter.post(
  '/reconciliation/findings/:findingId/notes',
  allowPermission('reconciliation.review'),
  controller.postFindingNote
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
