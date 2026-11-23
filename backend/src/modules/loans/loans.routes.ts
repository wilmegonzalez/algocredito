import { Router } from 'express';
import {
  allowAnyPermission,
  allowPermission
} from '../../core/security/auth.middleware.js';
import * as controller from './loans.controller.js';
import * as creditAssessments from './credit-assessments.service.js';
import * as interestRateChange from './interest-rate-change.service.js';
import {
  getLoanAmortization,
  getLoanAmortizationPdf
} from './loan-amortization.controller.js';

export const loansRouter = Router();

loansRouter.get('/loans', allowPermission('loans.view'), controller.getLoans);
loansRouter.get(
  '/clients/:clientId/loans',
  allowPermission('loans.view'),
  controller.getClientLoans
);
loansRouter.get(
  '/loan-client-options',
  allowPermission('loans.create'),
  controller.getLoanClientOptions
);
loansRouter.post(
  '/loans/simulate',
  allowAnyPermission('loans.view', 'loans.create'),
  allowPermission('loan-products.view'),
  controller.postLoanSimulation
);
loansRouter.get(
  '/loans/:id/amortization',
  allowPermission('loans.view'),
  getLoanAmortization
);
loansRouter.get(
  '/loans/:id/amortization.pdf',
  allowPermission('loans.view'),
  getLoanAmortizationPdf
);
loansRouter.get('/loans/:id/credit-assessments', allowPermission('loans.view'), creditAssessments.listCreditAssessments);
loansRouter.get('/loans/:id/credit-assessments/:version', allowPermission('loans.view'), creditAssessments.getCreditAssessment);
loansRouter.post('/loans/:id/credit-assessments', allowPermission('loans.view'), allowPermission('loans.edit'), creditAssessments.postCreditAssessment);
loansRouter.get('/loans/:id', allowPermission('loans.view'), controller.getLoansById);
loansRouter.post('/loans', allowPermission('loans.create'), controller.postLoans);
loansRouter.patch('/loans/:id', allowPermission('loans.edit'), controller.patchLoan);
loansRouter.post(
  '/loans/:id/review',
  allowPermission('loans.approve'),
  controller.postLoanReview
);
loansRouter.post(
  '/loans/:id/disburse',
  allowPermission('loans.disburse'),
  controller.postLoanDisbursement
);
/*
 * Cambiar la tasa de un préstamo vivo tiene permiso propio, no basta con
 * `loans.edit`: `loans.edit` gobierna préstamos sin desembolsar, donde nada
 * se ha comunicado todavía al cliente. Esto toca cuotas que ya existen.
 */
loansRouter.get(
  '/loans/:id/interest-rate-changes',
  allowPermission('loans.view'),
  interestRateChange.getInterestRateChanges
);
loansRouter.post(
  '/loans/:id/interest-rate-changes',
  allowPermission('loans.interest-rate.change'),
  interestRateChange.postInterestRateChange
);
