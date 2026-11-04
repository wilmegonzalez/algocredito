import type { RequestHandler } from 'express';
import * as service from './email.service.js';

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

export const getEmailSettings = handler(service.getSettings);
export const putEmailSettings = handler(service.saveSettings);
export const postEmailTest = handler(service.testSettings);
export const postEmailVerify = handler(service.verifySettings);
export const putEmailEnabled = handler(service.setEnabled);
