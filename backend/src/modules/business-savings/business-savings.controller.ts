import type { Request, RequestHandler } from 'express';
import { errors } from './business-savings.errors.js';
import * as service from './business-savings.service.js';

function respond(work: (req: Request) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try { res.json(await work(req)); }
    catch (error) {
      const issue = error as { code?: string; message?: string };
      if (issue.message && errors[issue.message]) {
        res.status(['BUSINESS_SAVINGS_SCOPE', 'BUSINESS_SAVINGS_SOD'].includes(issue.message) ? 403 : 409)
          .json({ code: issue.message, message: errors[issue.message] });
      } else if (issue.code === '23505') {
        res.status(409).json({ code: 'BUSINESS_SAVINGS_DUPLICATE', message: 'La versión o la firma ya está registrada.' });
      } else next(error);
    }
  };
}

export const listProducts = respond(service.listProducts);
export const updateProduct = respond(service.updateProduct);
export const readDossier = respond(service.readDossier);
export const createInstrument = respond(service.createInstrument);
export const captureSignature = respond(service.captureSignature);
export const reviewInstrument = respond(service.reviewInstrument);
