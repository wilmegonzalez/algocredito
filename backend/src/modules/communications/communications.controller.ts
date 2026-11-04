import type { Request, RequestHandler } from 'express';
import * as service from './communications.service.js';

const handler = (callback: (req: Request) => unknown, status = 200): RequestHandler => async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(status).json(await callback(req));
  } catch (error) {
    next(error);
  }
};

export const getSettings = handler(service.settings);
export const putRule = handler(service.saveRule);
export const postPreview = handler(service.preview);
export const getHistory = handler(service.history);
export const postResend = handler(service.resend, 202);
export const getReceiptEmail = handler(service.receiptEmailStatus);
export const postReceiptEmail = handler(service.sendReceiptEmail, 202);
export const getClientPreference = handler(service.clientPreference);
export const putClientPreference = handler(service.saveClientPreference);
