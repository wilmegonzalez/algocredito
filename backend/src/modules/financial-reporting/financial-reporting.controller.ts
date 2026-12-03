import type { RequestHandler } from 'express';
import * as service from './financial-reporting.service.js';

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

export const getStatement = handler(service.getStatement);
export const getLineAccounts = handler(service.getLineAccounts);
export const getAccountLines = handler(service.getAccountLines);
export const getConfiguration = handler(service.getConfiguration);
export const postReportLine = handler(service.createReportLine, 201);
export const patchReportLine = handler(service.updateReportLine);
export const postMapping = handler(service.mapAccount, 201);
export const deleteMapping = handler(service.unmapAccount);
export const postCashFlowRule = handler(service.createCashFlowRule, 201);
export const deleteCashFlowRule = handler(service.deleteCashFlowRule);
export const postCashEquivalent = handler(service.addCashEquivalent, 201);
export const deleteCashEquivalent = handler(service.removeCashEquivalent);

export const getStatementExport: RequestHandler = async (req, res, next) => {
  try {
    const file = await service.exportStatement(req);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', {
      pdf: 'application/pdf',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      csv: 'text/csv; charset=utf-8'
    }[file.format]);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(file.buffer);
  } catch (error) {
    next(error);
  }
};
