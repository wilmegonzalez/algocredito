import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './portfolio-rates.controller.js';

export const portfolioRatesRouter = Router();

portfolioRatesRouter.get(
  '/portfolio-rates/options',
  allowPermission('reports.view'),
  controller.getOptions
);
portfolioRatesRouter.get(
  '/portfolio-rates/summary',
  allowPermission('reports.view'),
  controller.getSummary
);
portfolioRatesRouter.get(
  '/portfolio-rates/history',
  allowPermission('reports.view'),
  controller.getHistory
);
portfolioRatesRouter.post(
  '/portfolio-rates/snapshots',
  allowPermission('organization.manage'),
  controller.postSnapshot
);
