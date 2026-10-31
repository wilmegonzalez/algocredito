import { Router } from 'express';
import { requireAuth } from '../../core/security/auth.middleware.js';
import { authRateLimiter } from './auth-flow.service.js';
import * as controller from './auth.controller.js';
import * as recovery from './password-recovery.controller.js';

export const authRouter = Router();

authRouter.post('/register', authRateLimiter, controller.postRegister);
authRouter.post('/bootstrap', authRateLimiter, controller.postBootstrap);
authRouter.post('/login', authRateLimiter, controller.postLogin);
// 178: recuperación de contraseña por correo (autoservicio o iniciada por soporte).
authRouter.post('/password-recovery', authRateLimiter, recovery.postPasswordRecoveryRequest);
authRouter.post('/password-recovery/verify', authRateLimiter, recovery.postPasswordRecoveryVerify);
authRouter.post('/password-recovery/complete', authRateLimiter, recovery.postPasswordRecoveryComplete);
authRouter.post('/select-organization', authRateLimiter, controller.postSelectOrganization);
authRouter.post('/refresh', authRateLimiter, controller.postRefresh);
authRouter.get('/organizations', requireAuth, controller.getOrganizations);
authRouter.get('/session', requireAuth, controller.getSession);
authRouter.post('/switch-organization', requireAuth, controller.postSwitchOrganization);
authRouter.post('/logout', requireAuth, controller.postLogout);
