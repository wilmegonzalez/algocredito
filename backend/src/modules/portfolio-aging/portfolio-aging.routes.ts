import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './portfolio-aging.controller.js';

export const portfolioAgingRouter = Router();

portfolioAgingRouter.get(
  '/portfolio-aging/buckets',
  allowPermission('reports.view'),
  controller.getBuckets
);
portfolioAgingRouter.put(
  '/portfolio-aging/buckets',
  allowPermission('organization.manage'),
  controller.putBuckets
);
portfolioAgingRouter.get(
  '/portfolio-aging/summary',
  allowPermission('reports.view'),
  controller.getSummary
);
portfolioAgingRouter.get(
  '/portfolio-aging/loans',
  allowPermission('reports.view'),
  controller.getLoans
);
portfolioAgingRouter.get(
  '/portfolio-aging/history',
  allowPermission('reports.view'),
  controller.getHistory
);
portfolioAgingRouter.post(
  '/portfolio-aging/snapshots',
  allowPermission('organization.manage'),
  controller.postSnapshot
);
