import type { RequestHandler } from 'express';
import * as service from './readiness.service.js';

const handler = (
  callback: (req: Parameters<RequestHandler>[0]) => Promise<unknown>,
  status = 200
): RequestHandler => async (req, res, next) => {
  try {
    res.status(status).json(await callback(req));
  } catch (error) {
    next(error);
  }
};

export const getSetupStatus = handler(service.setupStatus);
export const getProductionStatus = handler(service.productionStatus);
export const postSetupCompletion = handler(service.completeSetup);
