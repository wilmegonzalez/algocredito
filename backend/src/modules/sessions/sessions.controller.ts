import type { RequestHandler } from 'express';
import * as service from './sessions.service.js';

export const getSessions: RequestHandler = (req, res, next) => service.getSessions(req, res, next);
export const postSessionsRevokeOthers: RequestHandler = (req, res, next) => service.postSessionsRevokeOthers(req, res, next);
export const postSessionsRevokeAll: RequestHandler = (req, res, next) => service.postSessionsRevokeAll(req, res, next);
export const deleteSessionsBySessionId: RequestHandler = (req, res, next) => service.deleteSessionsBySessionId(req, res, next);
export const getAdminUsersByUserIdSessions: RequestHandler = (req, res, next) => service.getAdminUsersByUserIdSessions(req, res, next);
export const deleteAdminUsersByUserIdSessionsBySessionId: RequestHandler = (req, res, next) => service.deleteAdminUsersByUserIdSessionsBySessionId(req, res, next);
