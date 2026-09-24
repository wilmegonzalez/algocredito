import type { RequestHandler } from 'express';
import * as service from './platform.service.js';

export const getPlans: RequestHandler = (req, res, next) => service.getPlans(req, res, next);
export const refreshPlans: RequestHandler = (req, res, next) => service.refreshPlans(req, res, next);
export const getDeploymentConfig: RequestHandler = (req, res, next) =>
  service.getDeploymentConfig(req, res, next);
