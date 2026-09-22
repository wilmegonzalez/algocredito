import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './financial-operations.controller.js';

export const financialOperationsRouter = Router();

financialOperationsRouter.post(
  '/disbursements/:id/reverse',
  allowPermission('financial.disbursements.reverse'),
  controller.postDisbursementReversal
);
