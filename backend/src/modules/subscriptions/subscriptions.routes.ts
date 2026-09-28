import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './subscriptions.controller.js';
import * as billing from './billing.controller.js';
import * as platform from '../platform/platform.controller.js';

export const subscriptionsRouter = Router();
subscriptionsRouter.post('/subscription/dev-simulation', allowPermission('subscription.manage'), billing.postDevSimulation);

subscriptionsRouter.get('/subscription', allowPermission('subscription.view'), controller.getSubscription);
subscriptionsRouter.post(
  '/subscription/plans/refresh',
  allowPermission('subscription.view'),
  platform.refreshPlans
);
subscriptionsRouter.get(
  '/subscription/store-products',
  allowPermission('subscription.view'),
  controller.getStoreProducts
);
subscriptionsRouter.get(
  '/subscription/management-link',
  allowPermission('subscription.manage'),
  controller.getManagementLink
);
subscriptionsRouter.post(
  '/subscription/billing/payment-session',
  allowPermission('subscription.manage'),
  billing.postAlgoBackPaymentSession
);
subscriptionsRouter.post(
  '/subscription/billing/reconcile',
  allowPermission('subscription.manage'),
  billing.postAlgoBackReconciliation
);
subscriptionsRouter.post(
  '/subscription/purchase-intents',
  allowPermission('subscription.manage'),
  controller.createPurchaseIntent
);
subscriptionsRouter.post(
  '/subscription/store-purchases/verify',
  allowPermission('subscription.manage'),
  controller.verifyStorePurchase
);

/* Billing web: AlgoBack es la única autoridad. Apple/Google conservan arriba
 * sus rutas propias y nunca pasan por estos comandos. */
subscriptionsRouter.get(
  '/subscription/billing',
  allowPermission('subscription.view'),
  billing.getBilling
);
subscriptionsRouter.get(
  '/subscription/billing/payments',
  allowPermission('subscription.view'),
  billing.getAlgoBackPayments
);
subscriptionsRouter.get(
  '/subscription/integration-status',
  allowPermission('subscription.view'),
  billing.getIntegrationStatus
);
subscriptionsRouter.post(
  '/subscription/billing/plan',
  allowPermission('subscription.manage'),
  billing.postPlanSubscription
);
subscriptionsRouter.post(
  '/subscription/billing/charge-first',
  allowPermission('subscription.manage'),
  billing.postFirstAlgoBackCharge
);
subscriptionsRouter.post(
  '/subscription/billing/plan/cancel',
  allowPermission('subscription.manage'),
  billing.postPlanCancellation
);
subscriptionsRouter.post(
  '/subscription/billing/plan/resume',
  allowPermission('subscription.manage'),
  billing.postPlanResumption
);
