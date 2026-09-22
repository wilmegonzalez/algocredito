import type { RequestHandler } from 'express';
import * as service from './loans.service.js';

export const getLoans: RequestHandler = (req, res, next) => service.getLoans(req, res, next);
export const getClientLoans: RequestHandler = (req, res, next) =>
  service.getClientLoans(req, res, next);
export const getLoanClientOptions: RequestHandler = (req, res, next) =>
  service.getLoanClientOptions(req, res, next);
export const postLoanSimulation: RequestHandler = (req, res, next) =>
  service.postLoanSimulation(req, res, next);
export const getLoansById: RequestHandler = (req, res, next) => service.getLoansById(req, res, next);
export const postLoans: RequestHandler = (req, res, next) => service.postLoans(req, res, next);
export const patchLoan: RequestHandler = (req, res, next) => service.patchLoan(req, res, next);
export const postLoanReview: RequestHandler = (req, res, next) =>
  service.postLoanReview(req, res, next);
export const postLoanDisbursement: RequestHandler = (req, res, next) =>
  service.postLoanDisbursement(req, res, next);
