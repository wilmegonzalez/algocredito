import type { RequestHandler } from 'express';
import * as service from './dashboard.service.js';
import * as home from './home.service.js';

export const getDashboard: RequestHandler = (req, res, next) => service.getDashboard(req, res, next);
export const getHome: RequestHandler = (req, res, next) =>
  home.getHome(req).then((data) => res.json(data)).catch(next);
export const getOperationalContext: RequestHandler = (req, res, next) =>
  home.getOperationalContext(req).then((data) => res.json(data)).catch(next);
