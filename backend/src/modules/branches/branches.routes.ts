import { Router } from 'express';
import {
  allowAnyPermission,
  allowPermission
} from '../../core/security/auth.middleware.js';
import * as controller from './branches.controller.js';

export const branchesRouter = Router();

branchesRouter.get('/branches/context', controller.getContext);
branchesRouter.get(
  '/branches',
  allowPermission('branches.view'),
  controller.getBranches
);
branchesRouter.post(
  '/branches',
  allowPermission('branches.manage'),
  controller.postBranch
);
branchesRouter.patch(
  '/branches/:branchId',
  allowPermission('branches.manage'),
  controller.patchBranch
);
branchesRouter.post(
  '/branches/:branchId/status',
  allowPermission('branches.manage'),
  controller.postBranchStatus
);
branchesRouter.post(
  '/branches/:branchId/main',
  allowPermission('branches.manage'),
  controller.postBranchMain
);
branchesRouter.get(
  '/users/:membershipId/branches',
  allowAnyPermission('team.view', 'branches.users.assign'),
  controller.getMemberBranches
);
branchesRouter.put(
  '/users/:membershipId/branches',
  allowPermission('branches.users.assign'),
  controller.putMemberBranches
);
branchesRouter.post(
  '/clients/:clientId/branch-transfer',
  allowPermission('branches.clients.transfer'),
  controller.postClientTransfer
);
branchesRouter.get(
  '/clients/:clientId/branch-history',
  allowPermission('clients.view'),
  controller.getClientHistory
);
branchesRouter.post(
  '/loans/:loanId/branch-transfer',
  allowPermission('branches.loans.transfer'),
  controller.postLoanTransfer
);
branchesRouter.get(
  '/loans/:loanId/branch-history',
  allowPermission('loans.view'),
  controller.getLoanHistory
);
branchesRouter.get(
  '/branches/metrics',
  allowPermission('branches.reports.view'),
  controller.getMetrics
);
