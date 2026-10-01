import type { RequestHandler } from 'express';
import * as service from './accounting-close.service.js';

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

export const getYearEnd = handler(service.getYearEnd);
export const putYearEndSettings = handler(service.putYearEndSettings);
export const getYearClosePreview = handler(service.previewYearClose);
export const postYearClose = handler(service.closeFiscalYear, 201);
export const postYearCloseReverse = handler(service.reverseFiscalYearClose);
export const getAdoptions = handler(service.getAdoptions);
export const postAdoptionIntegrity = handler(service.checkIntegrity);
export const postAdoption = handler(service.prepareAdoption, 201);
export const postAdoptionApprove = handler(service.approveAdoption);
export const postAdoptionReplay = handler(service.replayAdoption);
export const postAdoptionCancel = handler(service.cancelAdoption);
export const postReconciliationRun = handler(service.runReconciliation, 201);
export const getReconciliationLatest = handler(service.latestReconciliation);
export const getHealth = handler(service.getAccountingHealth);
export const getEntryAudit = handler(service.getEntryAudit);
export const postEntrySupport = handler(service.addEntrySupport, 201);
export const getRetention = handler(service.getRetention);
export const putRetention = handler(service.putRetention);
