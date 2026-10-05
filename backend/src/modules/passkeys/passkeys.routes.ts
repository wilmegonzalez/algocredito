import { Router } from 'express';
import { requireAuth, requirePasswordChangeResolved } from '../../core/security/auth.middleware.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import * as controller from './passkeys.controller.js';

export const passkeysRouter = Router();
passkeysRouter.post('/passkeys/login/options', authRateLimiter, controller.postLoginOptions);
passkeysRouter.post('/passkeys/login/verify', authRateLimiter, controller.postLoginVerify);
passkeysRouter.use('/passkeys', requireAuth, requirePasswordChangeResolved);
passkeysRouter.get('/passkeys', controller.getPasskeys);
passkeysRouter.post('/passkeys/reauthenticate', authRateLimiter, controller.postReauthenticate);
passkeysRouter.post('/passkeys/registration/options', authRateLimiter, controller.postRegistrationOptions);
passkeysRouter.post('/passkeys/registration/verify', authRateLimiter, controller.postRegistrationVerify);
passkeysRouter.post('/passkeys/step-up/options', authRateLimiter, controller.postStepUpOptions);
passkeysRouter.post('/passkeys/step-up/verify', authRateLimiter, controller.postStepUpVerify);
passkeysRouter.patch('/passkeys/:id', authRateLimiter, controller.patchPasskey);
passkeysRouter.delete('/passkeys/:id', authRateLimiter, controller.deletePasskey);
