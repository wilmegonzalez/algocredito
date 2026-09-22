import express, { Router } from 'express';
import { config } from '../../core/config/environment.js';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './contracts.controller.js';

export const contractsRouter = Router();

contractsRouter.get(
  '/loans/:loanId/contracts',
  allowPermission('loans.contracts.view'),
  controller.getLoanContracts
);
contractsRouter.post(
  '/loans/:loanId/contracts',
  allowPermission('loans.contracts.manage'),
  controller.postLoanContract
);
contractsRouter.get(
  '/loan-contracts/:contractId',
  allowPermission('loans.contracts.view'),
  controller.getLoanContract
);
contractsRouter.get(
  '/loan-contracts/:contractId/pdf',
  allowPermission('loans.contracts.view'),
  controller.getLoanContractPdf
);
contractsRouter.post(
  '/loan-contracts/:contractId/sign',
  allowPermission('loans.contracts.manage'),
  controller.postLoanContractSignature
);
contractsRouter.post(
  '/loan-contracts/:contractId/reject',
  allowPermission('loans.contracts.manage'),
  controller.postLoanContractRejection
);
contractsRouter.put(
  '/loan-contracts/:contractId/signature-due',
  allowPermission('loans.contracts.manage'),
  controller.putLoanContractSignatureDue
);
contractsRouter.post(
  '/loan-documents/:documentId/reject',
  allowPermission('loans.contracts.manage'),
  controller.postLoanSupportingDocumentRejection
);
contractsRouter.put(
  '/loan-contracts/:contractId/signed-copy',
  allowPermission('loans.contracts.manage'),
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.putSignedContractCopy
);
contractsRouter.get(
  '/loan-contracts/:contractId/signed-copy',
  allowPermission('loans.contracts.view'),
  controller.getSignedContractCopy
);
contractsRouter.get(
  '/loans/:loanId/documents',
  allowPermission('loans.contracts.view'),
  controller.getLoanDocuments
);
contractsRouter.post(
  '/loans/:loanId/documents',
  allowPermission('loans.contracts.manage'),
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png'],
    limit: config.MAX_UPLOAD_BYTES
  }),
  controller.postLoanSupportingDocument
);
contractsRouter.get(
  '/loan-documents/:documentId/content',
  allowPermission('loans.contracts.view'),
  controller.getLoanSupportingDocumentContent
);
contractsRouter.post(
  '/loan-contracts/:contractId/archive',
  allowPermission('loans.contracts.archive'),
  controller.postLoanContractArchive
);
contractsRouter.post(
  '/loan-documents/:documentId/archive',
  allowPermission('loans.contracts.archive'),
  controller.postLoanSupportingDocumentArchive
);
contractsRouter.get(
  '/loan-contract-template',
  allowPermission('loans.contracts.view'),
  controller.getContractTemplate
);
// Antes de la ruta de creación no hace falta: distinto método HTTP.
contractsRouter.get(
  '/loan-contract-templates',
  allowPermission('loans.contracts.view'),
  controller.getContractTemplateHistory
);
contractsRouter.post(
  '/loan-contract-templates',
  allowPermission('loans.contracts.manage'),
  controller.postContractTemplate
);
