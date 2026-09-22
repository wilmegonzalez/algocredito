import type { RequestHandler } from 'express';
import * as service from './collections.service.js';

export const getDelinquencyPortfolio: RequestHandler = (req, res, next) =>
  service.getDelinquencyPortfolio(req, res, next);
export const getDailyCollectionSummary: RequestHandler = (req, res, next) =>
  service.getDailyCollectionSummary(req, res, next);
export const getLoanCollectionHistory: RequestHandler = (req, res, next) =>
  service.getLoanCollectionHistory(req, res, next);
export const postCollectionAction: RequestHandler = (req, res, next) =>
  service.postCollectionAction(req, res, next);
export const postPaymentPromise: RequestHandler = (req, res, next) =>
  service.postPaymentPromise(req, res, next);
export const postPaymentAgreement: RequestHandler = (req, res, next) =>
  service.postPaymentAgreement(req, res, next);
