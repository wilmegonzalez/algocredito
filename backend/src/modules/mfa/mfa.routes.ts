import { Router } from 'express';
import {
  allowPermission,
  requireAuth,
  requirePasswordChangeResolved
} from '../../core/security/auth.middleware.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import * as controller from './mfa.controller.js';

export const mfaRouter = Router();

mfaRouter.post('/mfa/preauth/setup', authRateLimiter, controller.postPreauthSetup);
mfaRouter.post('/mfa/preauth/verify', authRateLimiter, controller.postPreauthVerify);

mfaRouter.get(
  '/mfa/status',
  requireAuth,
  requirePasswordChangeResolved,
  controller.getStatus
);
mfaRouter.post(
  '/mfa/enrollment/start',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postEnrollmentStart
);
mfaRouter.post(
  '/mfa/enrollment/confirm',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postEnrollmentConfirm
);
mfaRouter.post(
  '/mfa/disable',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postDisable
);
mfaRouter.post(
  '/mfa/recovery/regenerate',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postRecoveryRegenerate
);
mfaRouter.post(
  '/mfa/replacement/start',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postReplacementStart
);
mfaRouter.post(
  '/mfa/replacement/confirm',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  controller.postReplacementConfirm
);
mfaRouter.patch(
  '/mfa/policy',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  allowPermission('organization.mfa.policy'),
  controller.patchPolicy
);
mfaRouter.post(
  '/mfa/users/:membershipId/reset',
  requireAuth,
  requirePasswordChangeResolved,
  authRateLimiter,
  allowPermission('users.mfa.reset'),
  controller.postMemberReset
);
