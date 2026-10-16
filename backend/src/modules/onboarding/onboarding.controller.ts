import type { RequestHandler } from 'express';
import * as service from './onboarding.service.js';
const handler = (callback: typeof service.status): RequestHandler => async (req, res, next) => {
  try {
    res.json(await callback(req));
  }
  catch(error) {
    next(error);
  }
};
export const getOnboarding = handler(service.status);
export const postOnboarding = handler(service.update);
