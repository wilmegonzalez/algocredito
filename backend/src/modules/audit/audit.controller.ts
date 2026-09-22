import type { RequestHandler } from 'express';
import * as service from './audit.service.js';

export const getAuditLogs: RequestHandler = (req, res, next) => service.getAuditLogs(req, res, next);
export const getUserAuditLogs: RequestHandler = (req, res, next) =>
  service.getUserAuditLogs(req, res, next);
export const getLoanAuditLogs: RequestHandler = (req, res, next) =>
  service.getLoanAuditLogs(req, res, next);
