import type { RequestHandler } from 'express';
import { respondWithReportFile } from '../reports/report-export.http.js';
import * as service from './fiscal.service.js';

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

export const getOverview = handler(service.getFiscalOverview);
export const putProfile = handler(service.publishTaxProfile, 201);
export const postTaxCode = handler(service.publishTaxCode, 201);
export const postChargeRule = handler(service.publishChargeRule, 201);
export const postTaxAccount = handler(service.addTaxAccount, 201);
export const postTaxAccountDeactivate = handler(service.deactivateTaxAccount);
export const postSequence = handler(service.createSequence, 201);
export const postSequenceClose = handler(service.closeSequence);
export const postSequenceVoid = handler(service.voidNextNumber, 201);
export const getDocuments = handler(service.listDocuments);
export const getDocument = handler(service.getDocument);
export const postPaymentDocument = handler(service.issuePaymentDocument, 201);
export const postPendingPaymentDocuments = handler(service.issuePendingPaymentDocuments);
export const postReceivedDocument = handler(service.recordReceivedDocument, 201);
export const postIssuedDocument = handler(service.issueManualDocument, 201);
export const postDocumentVoid = handler(service.voidDocument);
export const getReport = handler(service.previewReport);
export const postExport = handler(service.createExport, 201);
export const getExports = handler(service.listExports);
export const postExportFiled = handler(service.fileExport);
export const getIr2Configuration = handler(service.listIr2Configuration);
export const getIr2Report = handler(service.ir2Report);
export const postIr2Line = handler(service.createIr2Line, 201);
export const deleteIr2Line = handler(service.deleteIr2Line);
export const postIr2Mapping = handler(service.mapIr2Account, 201);
export const deleteIr2Mapping = handler(service.unmapIr2Account);
export const postAdjustment = handler(service.createAdjustment, 201);
export const postAdjustmentVoid = handler(service.voidAdjustment);
export const postDepreciation = handler(service.createDepreciation, 201);
export const postDepreciationVoid = handler(service.voidDepreciation);
export const postNondeductibleRule = handler(service.publishNondeductibleRule, 201);
export const getSalesReconciliation = handler(service.salesReconciliation);
export const getPurchasesReconciliation = handler(service.purchasesReconciliation);
export const getItbisReconciliation = handler(service.itbisReconciliation);
export const getIr2Reconciliation = handler(service.ir2Reconciliation);

/** El archivo exportado, tal como se guardó (su SHA-256 viaja en la cabecera). */
export const getExportContent: RequestHandler = async (req, res, next) => {
  try {
    const file = await service.exportContent(req);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-SHA256', file.contentSha256);
    res.status(200).send(file.content);
  } catch (error) {
    next(error);
  }
};


export const getInternalSummaryExport = respondWithReportFile(service.exportInternalSummary);
