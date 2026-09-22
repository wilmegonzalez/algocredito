import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './collection-goals.controller.js';

export const collectionGoalsRouter = Router();

collectionGoalsRouter.get(
  '/collection-goals/options',
  allowPermission('collection-goals.view'),
  controller.getOptions
);
collectionGoalsRouter.get(
  '/collection-goals',
  allowPermission('collection-goals.view'),
  controller.getGoals
);
collectionGoalsRouter.get(
  '/collection-goals/:goalId/progress',
  allowPermission('collection-goals.view'),
  controller.getProgress
);
collectionGoalsRouter.get(
  '/collection-goals/:goalId/details',
  allowPermission('collection-goals.view'),
  controller.getDetails
);
collectionGoalsRouter.post(
  '/collection-goals/:goalId/refresh',
  allowPermission('collection-goals.view'),
  controller.postRefresh
);
collectionGoalsRouter.put(
  '/collection-goals/payments/:paymentId/attribution',
  allowPermission('collection-goals.manage'),
  controller.putPaymentAttribution
);
collectionGoalsRouter.post(
  '/collection-goals',
  allowPermission('collection-goals.manage'),
  controller.postGoal
);
collectionGoalsRouter.put(
  '/collection-goals/:goalId',
  allowPermission('collection-goals.manage'),
  controller.putGoal
);
collectionGoalsRouter.post(
  '/collection-goals/:goalId/activate',
  allowPermission('collection-goals.manage'),
  controller.postActivate
);
collectionGoalsRouter.post(
  '/collection-goals/:goalId/close',
  allowPermission('collection-goals.manage'),
  controller.postClose
);
collectionGoalsRouter.post(
  '/collection-goals/:goalId/cancel',
  allowPermission('collection-goals.manage'),
  controller.postCancel
);
