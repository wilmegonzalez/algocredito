import type { RequestHandler } from 'express';
import * as service from './financial-operations.service.js';

export const postDisbursementReversal: RequestHandler = (req, res, next) =>
  service.postDisbursementReversal(req, res, next);
