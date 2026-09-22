import { Router } from 'express';
import { allowRoles, requireAuth, requirePasswordChangeResolved } from '../../core/security/auth.middleware.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import * as controller from './sessions.controller.js';

export const sessionsRouter = Router();

sessionsRouter.get('/sessions', requireAuth, requirePasswordChangeResolved, controller.getSessions);
sessionsRouter.post('/sessions/revoke-others', authRateLimiter, requireAuth, requirePasswordChangeResolved, controller.postSessionsRevokeOthers);
sessionsRouter.post('/sessions/revoke-all', authRateLimiter, requireAuth, requirePasswordChangeResolved, controller.postSessionsRevokeAll);
sessionsRouter.delete('/sessions/:sessionId', authRateLimiter, requireAuth, requirePasswordChangeResolved, controller.deleteSessionsBySessionId);
sessionsRouter.get('/admin/users/:userId/sessions', authRateLimiter, requireAuth, requirePasswordChangeResolved, allowRoles('OWNER'), controller.getAdminUsersByUserIdSessions);
sessionsRouter.delete('/admin/users/:userId/sessions/:sessionId', authRateLimiter, requireAuth, requirePasswordChangeResolved, allowRoles('OWNER'), controller.deleteAdminUsersByUserIdSessionsBySessionId);
