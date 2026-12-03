import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowPermission, requireBusinessWeb } from '../../core/security/auth.middleware.js';
import * as controller from './business-lending.controller.js';

/** K4-A/K4-B: financiamiento empresarial. Ninguna ruta de este módulo mueve dinero. */
export const businessLendingRouter = Router();

businessLendingRouter.get('/loan-products/:id/party-eligibility', allowPermission('loan-products.view'), controller.getProductEligibility);
businessLendingRouter.post('/loan-products/:id/party-eligibility', allowPermission('loan-products.manage'), requireBusinessWeb, controller.postProductEligibility);

businessLendingRouter.get('/clients/:id/business-financials', allowPermission('clients.view'), allowPermission('loans.view'), controller.getAnalyses);
businessLendingRouter.post('/clients/:id/business-financials', allowPermission('clients.company.manage'), allowPermission('loans.edit'), requireBusinessWeb, controller.postAnalysis);

businessLendingRouter.get('/clients/:id/representation-limits', allowPermission('clients.view'), controller.getPowerLimits);
businessLendingRouter.post('/clients/:id/representation-powers/:powerId/limits', allowPermission('clients.company.manage'), requireBusinessWeb, controller.postPowerLimit);
businessLendingRouter.post('/clients/:id/representation-limits/:limitId/review', allowPermission('clients.company.review'), requireBusinessWeb, controller.postPowerLimitReview);
businessLendingRouter.post('/clients/:id/representation-limits/:limitId/revoke', allowPermission('clients.company.manage'), requireBusinessWeb, controller.postPowerLimitRevoke);

businessLendingRouter.get('/clients/:id/business-lending/readiness', allowPermission('clients.view'), allowPermission('loans.view'), controller.getReadiness);

// K4-B: firmas de representantes sobre el contrato de una empresa (evidencia en el cuerpo).
businessLendingRouter.get('/loan-contracts/:contractId/business-signatures', allowPermission('loans.contracts.view'), controller.getContractSignatures);
businessLendingRouter.put('/loan-contracts/:contractId/business-signatures', allowPermission('loans.contracts.manage'), requireBusinessWeb,
  express.raw({ type: ['application/pdf', 'image/jpeg', 'image/png'], limit: config.MAX_UPLOAD_BYTES }), controller.putContractSignature);
