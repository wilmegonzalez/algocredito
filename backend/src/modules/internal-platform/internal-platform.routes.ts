import { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { rateLimit } from '../../core/security/http-security.middleware.js';
import * as controller from './internal-platform.controller.js';
import {
  parseInternalJsonBody,
  requireInternalMachine
} from './internal-platform.middleware.js';

export const internalPlatformRouter = Router();

internalPlatformRouter.use(rateLimit({
  windowMs: config.INTERNAL_PLATFORM_RATE_LIMIT_WINDOW_MS,
  max: config.INTERNAL_PLATFORM_RATE_LIMIT_MAX,
  scope: 'internal-platform'
}));
internalPlatformRouter.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
});
internalPlatformRouter.use(requireInternalMachine);
internalPlatformRouter.use(parseInternalJsonBody);

internalPlatformRouter.get('/tenants', controller.getTenants);
internalPlatformRouter.get('/operations/health', controller.getOperationalHealth);
internalPlatformRouter.get(
  '/operations/health/:component',
  controller.getOperationalComponentHealth
);
internalPlatformRouter.get('/tenants/:tenantId', controller.getTenant);
internalPlatformRouter.get('/tenants/:tenantId/overview', controller.getTenantOverview);
internalPlatformRouter.post('/tenants/:tenantId/suspend', controller.postSuspend);
internalPlatformRouter.post('/tenants/:tenantId/reactivate', controller.postReactivate);
internalPlatformRouter.post('/tenants/:tenantId/trial/extend', controller.postExtendTrial);
internalPlatformRouter.post(
  '/tenants/:tenantId/trial/grant-14-days',
  controller.postGrantTrial14Days
);
internalPlatformRouter.get(
  '/tenants/:tenantId/subscription',
  controller.getSubscription
);
internalPlatformRouter.post(
  '/tenants/:tenantId/subscription/extend',
  controller.postExtendSubscription
);
internalPlatformRouter.post(
  '/tenants/:tenantId/subscription/change-plan',
  controller.postChangeSubscriptionPlan
);
internalPlatformRouter.post(
  '/tenants/:tenantId/subscription/algoback-link',
  controller.postLinkAlgoBackSubscription
);
internalPlatformRouter.post(
  '/tenants/:tenantId/subscription/cancellation-recovery',
  controller.postCancellationRecovery
);
internalPlatformRouter.get(
  '/tenants/:tenantId/subscription/cancellation-recovery',
  controller.getCancellationRecovery
);
internalPlatformRouter.get('/tenants/:tenantId/account-authorizations', controller.getAccountAuthorizations);
internalPlatformRouter.post('/tenants/:tenantId/account-authorizations', controller.postAccountAuthorization);
internalPlatformRouter.get('/tenants/:tenantId/account-institution-links', controller.getInstitutionLinks);
internalPlatformRouter.get('/tenants/:tenantId/account-institution-links/documents/:documentId', controller.getInstitutionLinkDocument);
internalPlatformRouter.post('/tenants/:tenantId/account-institution-links/:linkId/decision', controller.postInstitutionLinkDecision);
