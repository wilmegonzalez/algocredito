import type { RequestHandler } from 'express';
import * as service from './timeline.service.js';

export const getEntityTimeline: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.entityTimeline(req));
  } catch (error) {
    next(error);
  }
};
