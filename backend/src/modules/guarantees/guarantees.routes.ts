import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as valuation from './collateral-valuation.service.js';
import * as controller from './guarantees.controller.js';

export const guaranteesRouter = Router();

guaranteesRouter.get('/collateral-valuations', allowPermission('guarantees.view'), valuation.getCollateralValuations);
guaranteesRouter.get('/collateral-coverage', allowPermission('guarantees.view'), valuation.getCollateralCoverage);
guaranteesRouter.post('/collateral-valuation-methods', allowPermission('guarantees.create'), valuation.proposeCollateralMethod);
guaranteesRouter.post('/collateral-valuation-methods/:versionId/review', allowPermission('guarantees.validate'), valuation.decideCollateralMethod);
guaranteesRouter.post('/collateral/:collateralId/valuations', allowPermission('guarantees.create'), valuation.proposeCollateralValue);
guaranteesRouter.post('/collateral-valuations/:versionId/review', allowPermission('guarantees.validate'), valuation.decideCollateralValue);

guaranteesRouter.get('/loans/:loanId/guarantees', allowPermission('guarantees.view'), controller.getLoanGuarantees);
guaranteesRouter.get('/loans/:loanId/guarantees/options', allowPermission('guarantees.view'), allowPermission('guarantees.create'), controller.getGuaranteeOptions);
guaranteesRouter.get('/loans/:loanId/guarantees/obligations', allowPermission('guarantees.view'), controller.getGuaranteeObligations);
guaranteesRouter.patch('/guarantors/:id/contact', allowPermission('guarantees.view'), allowPermission('guarantees.create'), controller.patchGuarantorContact);
guaranteesRouter.get('/clients/:clientId/guarantees', allowPermission('clients.view'),
  allowPermission('guarantees.view'), allowPermission('loans.view'), controller.getClientGuarantees);
guaranteesRouter.post('/clients/:clientId/guarantors', allowPermission('guarantees.create'), controller.postGuarantor);
guaranteesRouter.post('/clients/:clientId/company-guarantors', allowPermission('guarantees.create'), controller.postCompanyGuarantor);
guaranteesRouter.post('/loans/:loanId/guarantors/:guarantorId', allowPermission('guarantees.create'), controller.postLoanGuarantor);
guaranteesRouter.post('/clients/:clientId/collateral', allowPermission('guarantees.create'), controller.postCollateral);
guaranteesRouter.post('/loans/:loanId/collateral/:collateralId', allowPermission('guarantees.create'), controller.postLoanCollateral);
guaranteesRouter.post('/guarantors/:id/validate', allowPermission('guarantees.validate'), controller.postGuarantorValidation);
guaranteesRouter.post('/collateral/:id/validate', allowPermission('guarantees.validate'), controller.postCollateralValidation);
guaranteesRouter.post(
  '/guarantee-documents',
  allowPermission('guarantees.create'),
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.postGuaranteeDocument
);
guaranteesRouter.get('/guarantee-documents/:id/content', allowPermission('guarantees.view'), controller.getGuaranteeDocumentContent);
guaranteesRouter.post('/guarantee-documents/:id/archive', allowPermission('guarantees.archive'), controller.postGuaranteeDocumentArchive);
guaranteesRouter.post('/loan-guarantors/:id/archive', allowPermission('guarantees.archive'), controller.postLoanGuarantorArchive);
guaranteesRouter.post('/loan-collateral/:id/archive', allowPermission('guarantees.archive'), controller.postLoanCollateralArchive);
