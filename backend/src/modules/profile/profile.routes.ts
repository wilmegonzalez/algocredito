import { Router } from 'express';
import { requireAuth, requirePasswordChangeResolved } from '../../core/security/auth.middleware.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import * as controller from './profile.controller.js';

export const profileRouter = Router();

profileRouter.get('/profile', requireAuth, requirePasswordChangeResolved, controller.getProfile);
profileRouter.patch('/profile/session-preference', authRateLimiter, requireAuth, requirePasswordChangeResolved, controller.patchProfileSessionPreference);
profileRouter.post('/change-password', authRateLimiter, requireAuth, controller.postChangePassword);
