import type { RequestHandler } from 'express';
import * as service from './payments.service.js';

export const getPayments: RequestHandler = (req, res, next) => service.getPayments(req, res, next);
export const getPaymentCollectors: RequestHandler = (req, res, next) =>
  service.getPaymentCollectors(req, res, next);
export const postPayments: RequestHandler = (req, res, next) => service.postPayments(req, res, next);
export const postPaymentVoid: RequestHandler = (req, res, next) =>
  service.postPaymentVoid(req, res, next);
export const postPaymentPreview: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.previewPayment(req));
  } catch (error) {
    next(error);
  }
};
export const getPaymentDueContext: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.paymentDueContext(req));
  } catch (error) {
    next(error);
  }
};
