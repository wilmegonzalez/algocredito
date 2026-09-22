import type { RequestHandler } from 'express';
import * as service from './contracts.service.js';

export const getLoanContracts: RequestHandler = (req, res, next) =>
  service.getLoanContracts(req, res, next);
export const postLoanContract: RequestHandler = (req, res, next) =>
  service.postLoanContract(req, res, next);
export const getLoanContract: RequestHandler = (req, res, next) =>
  service.getLoanContract(req, res, next);
export const getLoanContractPdf: RequestHandler = (req, res, next) =>
  service.getLoanContractPdf(req, res, next);
export const postLoanContractSignature: RequestHandler = (req, res, next) =>
  service.postLoanContractSignature(req, res, next);
export const postLoanContractRejection: RequestHandler = (req, res, next) =>
  service.postLoanContractRejection(req, res, next);
export const putLoanContractSignatureDue: RequestHandler = (req, res, next) =>
  service.putLoanContractSignatureDue(req, res, next);
export const postLoanSupportingDocumentRejection: RequestHandler = (req, res, next) =>
  service.postLoanSupportingDocumentRejection(req, res, next);
export const putSignedContractCopy: RequestHandler = (req, res, next) =>
  service.putSignedContractCopy(req, res, next);
export const getSignedContractCopy: RequestHandler = (req, res, next) =>
  service.getSignedContractCopy(req, res, next);
export const getLoanDocuments: RequestHandler = (req, res, next) =>
  service.getLoanDocuments(req, res, next);
export const postLoanSupportingDocument: RequestHandler = (req, res, next) =>
  service.postLoanSupportingDocument(req, res, next);
export const getLoanSupportingDocumentContent: RequestHandler =
  (req, res, next) =>
    service.getLoanSupportingDocumentContent(req, res, next);
export const postLoanContractArchive: RequestHandler = (req, res, next) =>
  service.postLoanContractArchive(req, res, next);
export const postLoanSupportingDocumentArchive: RequestHandler =
  (req, res, next) =>
    service.postLoanSupportingDocumentArchive(req, res, next);
export const getContractTemplate: RequestHandler = (req, res, next) =>
  service.getContractTemplate(req, res, next);
export const getContractTemplateHistory: RequestHandler = (req, res, next) =>
  service.getContractTemplateHistory(req, res, next);
export const postContractTemplate: RequestHandler = (req, res, next) =>
  service.postContractTemplate(req, res, next);
