import type { RequestHandler } from 'express';
import * as service from './business-officers.service.js';

const handler = (
  callback: (req: Parameters<RequestHandler>[0]) => Promise<unknown>,
  status = 200
): RequestHandler => async (req, res, next) => {
  try {
    res.status(status).json(await callback(req));
  } catch (error) {
    next(error);
  }
};

export const getEligibleOfficers = handler(service.listEligible);
export const getOfficerProfile = handler(service.officerProfile);
export const postOfficer = handler(service.assignOfficer, 201);
export const postOfficerWithdrawal = handler(service.withdrawOfficer);
export const postTransferPreview = handler(service.previewTransfer);
export const postTransfer = handler(service.transferPortfolio, 201);
export const getTransfers = handler(service.listTransfers);
export const getEntityHistory = handler(service.entityHistory);
export const getBackfillReview = handler(service.listBackfillReview);
export const postBackfillReview = handler(service.resolveBackfillReview);
