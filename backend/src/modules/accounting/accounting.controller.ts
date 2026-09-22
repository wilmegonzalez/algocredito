import type { RequestHandler } from 'express';
import * as service from './accounting.service.js';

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

export const getAccounts = handler(service.listAccounts);
export const postAccount = handler(service.createAccount, 201);
export const patchAccount = handler(service.updateAccount);

export const getPeriods = handler(service.listPeriods);
export const postPeriodClose = handler(service.closePeriod);
export const postPeriodReopen = handler(service.reopenPeriod);

export const getMappings = handler(service.listMappings);
export const putMapping = handler(service.saveMapping, 201);
export const getAccountRoles = handler(service.listAccountRoles);
export const putAccountRole = handler(service.saveAccountRole, 201);
export const getEvents = handler(service.listEvents);

export const getEntries = handler(service.listEntries);
export const getEntry = handler(service.entryDetail);

export const getUnmapped = handler(service.listUnmapped);
export const postUnmappedResolve = handler(service.resolveUnmapped);

export const getUnaccountedReport = handler(service.unaccountedOperations);
export const getReconciliationReport = handler(service.reconciliation);
export const getLoanReconciliationReport = handler(service.loanReconciliation);
export const getCashReconciliationReport = handler(service.cashReconciliation);
export const getTrialBalance = handler(service.trialBalance);
export const getGeneralLedger = handler(service.generalLedger);
export const getPeriodPreflight = handler(service.periodPreflight);
export const getPeriodTransitions = handler(service.periodTransitions);
export const getSummaryReport = handler(service.report);

export const getExports = handler(service.listExports);
export const postExport = handler(service.createExport, 201);

export const getExportDownload: RequestHandler = async (req, res, next) => {
  try {
    const { csv } = await service.downloadExport(req) as { csv: string };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="contabilidad-${req.params.batchId}.csv"`
    );
    res.send(csv);
  } catch (error) {
    next(error);
  }
};
