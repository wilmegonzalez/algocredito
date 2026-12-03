import type { RequestHandler } from 'express';
import * as service from './guarantees.service.js';

export const getLoanGuarantees: RequestHandler = (req, res, next) =>
  service.getLoanGuarantees(req, res, next);
export const getGuaranteeOptions: RequestHandler = (req, res, next) =>
  service.getGuaranteeOptions(req, res, next);
export const getGuaranteeObligations: RequestHandler = (req, res, next) =>
  service.getGuaranteeObligations(req, res, next);
export const patchGuarantorContact: RequestHandler = (req, res, next) =>
  service.patchGuarantorContact(req, res, next);
export const postGuarantor: RequestHandler = (req, res, next) =>
  service.postGuarantor(req, res, next);
export const postLoanGuarantor: RequestHandler = (req, res, next) =>
  service.postLoanGuarantor(req, res, next);
export const postCollateral: RequestHandler = (req, res, next) =>
  service.postCollateral(req, res, next);
export const postLoanCollateral: RequestHandler = (req, res, next) =>
  service.postLoanCollateral(req, res, next);
export const postGuarantorValidation: RequestHandler = (req, res, next) =>
  service.postGuarantorValidation(req, res, next);
export const postCollateralValidation: RequestHandler = (req, res, next) =>
  service.postCollateralValidation(req, res, next);
export const postGuaranteeDocument: RequestHandler = (req, res, next) =>
  service.postGuaranteeDocument(req, res, next);
export const getGuaranteeDocumentContent: RequestHandler = (req, res, next) =>
  service.getGuaranteeDocumentContent(req, res, next);
export const postGuaranteeDocumentArchive: RequestHandler = (req, res, next) =>
  service.postGuaranteeDocumentArchive(req, res, next);
export const postLoanGuarantorArchive: RequestHandler = (req, res, next) =>
  service.postLoanGuarantorArchive(req, res, next);
export const postLoanCollateralArchive: RequestHandler = (req, res, next) =>
  service.postLoanCollateralArchive(req, res, next);

export const getClientGuarantees: RequestHandler = (req, res, next) =>
  service.getClientGuarantees(req, res, next);
export const postCompanyGuarantor: RequestHandler = (req, res, next) =>
  service.postCompanyGuarantor(req, res, next);
