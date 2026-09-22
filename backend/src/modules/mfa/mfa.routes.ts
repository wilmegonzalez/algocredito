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
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postEnrollmentStart
);
mfaRouter.post(
  '/mfa/enrollment/confirm',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postEnrollmentConfirm
);
mfaRouter.post(
  '/mfa/disable',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postDisable
);
mfaRouter.post(
  '/mfa/recovery/regenerate',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postRecoveryRegenerate
);
mfaRouter.post(
  '/mfa/replacement/start',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postReplacementStart
);
mfaRouter.post(
  '/mfa/replacement/confirm',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  controller.postReplacementConfirm
);
mfaRouter.patch(
  '/mfa/policy',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  allowPermission('organization.mfa.policy'),
  controller.patchPolicy
);
mfaRouter.post(
  '/mfa/users/:membershipId/reset',
  authRateLimiter,
  requireAuth,
  requirePasswordChangeResolved,
  allowPermission('users.mfa.reset'),
  controller.postMemberReset
);
