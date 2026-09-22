import { Router } from 'express';
import { requireAuth } from '../../core/security/auth.middleware.js';
import { authRateLimiter } from './auth-flow.service.js';
import * as controller from './auth.controller.js';

export const authRouter = Router();

authRouter.post('/register', authRateLimiter, controller.postRegister);
authRouter.post('/bootstrap', authRateLimiter, controller.postBootstrap);
authRouter.post('/login', authRateLimiter, controller.postLogin);
authRouter.post('/select-organization', authRateLimiter, controller.postSelectOrganization);
authRouter.post('/refresh', authRateLimiter, controller.postRefresh);
authRouter.get('/organizations', requireAuth, controller.getOrganizations);
authRouter.get('/session', requireAuth, controller.getSession);
authRouter.post('/switch-organization', requireAuth, controller.postSwitchOrganization);
authRouter.post('/logout', requireAuth, controller.postLogout);
