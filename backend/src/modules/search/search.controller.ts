import type { RequestHandler } from 'express';
import * as service from './search.service.js';

export const getGlobalSearch: RequestHandler = (req, res, next) =>
  service.getGlobalSearch(req, res, next);
