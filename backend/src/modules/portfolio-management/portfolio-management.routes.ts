import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './portfolio-management.controller.js';

export const portfolioManagementRouter = Router();

portfolioManagementRouter.post(
  '/portfolio-management/preview',
  allowPermission('portfolio.segments.view'),
  controller.postPreview
);
portfolioManagementRouter.post(
  '/portfolio-management/export.csv',
  allowPermission('portfolio.export'),
  controller.postExport
);
portfolioManagementRouter.get(
  '/portfolio-management/options',
  allowPermission('portfolio.segments.view'),
  controller.getOptions
);
portfolioManagementRouter.get(
  '/portfolio-management/segments',
  allowPermission('portfolio.segments.view'),
  controller.getSegments
);
portfolioManagementRouter.post(
  '/portfolio-management/segments',
  allowPermission('portfolio.segments.manage'),
  controller.postSegment
);
portfolioManagementRouter.put(
  '/portfolio-management/segments/:segmentId',
  allowPermission('portfolio.segments.manage'),
  controller.putSegment
);
portfolioManagementRouter.get(
  '/portfolio-management/targets',
  allowPermission('portfolio.assign'),
  controller.getTargets
);
portfolioManagementRouter.post(
  '/portfolio-management/targets',
  allowPermission('portfolio.targets.manage'),
  controller.postTarget
);
portfolioManagementRouter.put(
  '/portfolio-management/targets/:targetId',
  allowPermission('portfolio.targets.manage'),
  controller.putTarget
);
portfolioManagementRouter.post(
  '/portfolio-management/assignment-jobs',
  allowPermission('portfolio.assign'),
  controller.postAssignmentJob
);
portfolioManagementRouter.get(
  '/portfolio-management/assignment-jobs/:jobId',
  allowPermission('portfolio.assign'),
  controller.getAssignmentJob
);
portfolioManagementRouter.get(
  '/portfolio-management/assignment-history',
  allowPermission('portfolio.segments.view'),
  controller.getAssignmentHistory
);
