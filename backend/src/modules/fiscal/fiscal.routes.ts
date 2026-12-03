import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './fiscal.controller.js';

/**
 * Capa fiscal (142). Cuelga de /accounting para compartir el módulo del plan;
 * no escribe en el mayor.
 */
export const fiscalRouter = Router();

const view = allowPermission('fiscal.view');
const manage = allowPermission('fiscal.manage');
const issue = allowPermission('fiscal.documents.issue');
const voiding = allowPermission('fiscal.documents.void');
const exporting = allowPermission('fiscal.reports.export');

fiscalRouter.get('/accounting/fiscal/overview', view, controller.getOverview);
fiscalRouter.put('/accounting/fiscal/profile', manage, controller.putProfile);
fiscalRouter.post('/accounting/fiscal/tax-codes', manage, controller.postTaxCode);
fiscalRouter.post('/accounting/fiscal/charge-rules', manage, controller.postChargeRule);
fiscalRouter.post('/accounting/fiscal/tax-accounts', manage, controller.postTaxAccount);
fiscalRouter.post('/accounting/fiscal/tax-accounts/:mappingId/deactivate', manage, controller.postTaxAccountDeactivate);
fiscalRouter.post('/accounting/fiscal/sequences', manage, controller.postSequence);
fiscalRouter.post('/accounting/fiscal/sequences/:sequenceId/close', manage, controller.postSequenceClose);
fiscalRouter.post('/accounting/fiscal/sequences/:sequenceId/voids', voiding, controller.postSequenceVoid);

fiscalRouter.get('/accounting/fiscal/documents', view, controller.getDocuments);
fiscalRouter.post('/accounting/fiscal/documents/received', issue, controller.postReceivedDocument);
fiscalRouter.post('/accounting/fiscal/documents/issued', issue, controller.postIssuedDocument);
fiscalRouter.post('/accounting/fiscal/documents/from-payments', issue, controller.postPendingPaymentDocuments);
fiscalRouter.post('/accounting/fiscal/documents/from-payment/:paymentId', issue, controller.postPaymentDocument);
fiscalRouter.get('/accounting/fiscal/documents/:documentId', view, controller.getDocument);
fiscalRouter.post('/accounting/fiscal/documents/:documentId/void', voiding, controller.postDocumentVoid);

fiscalRouter.get('/accounting/fiscal/exports', view, controller.getExports);
fiscalRouter.get('/accounting/fiscal/exports/:exportId/content', exporting, controller.getExportContent);
fiscalRouter.post('/accounting/fiscal/exports/:exportId/file', exporting, controller.postExportFiled);
fiscalRouter.get('/accounting/fiscal/reports/:report', view, controller.getReport);
fiscalRouter.get('/accounting/fiscal/reports/:report/internal-summary', view, exporting, controller.getInternalSummaryExport);
fiscalRouter.post('/accounting/fiscal/reports/:report/exports', exporting, controller.postExport);

fiscalRouter.get('/accounting/fiscal/ir2', view, controller.getIr2Configuration);
fiscalRouter.get('/accounting/fiscal/ir2/report', view, controller.getIr2Report);
fiscalRouter.post('/accounting/fiscal/ir2/lines', manage, controller.postIr2Line);
fiscalRouter.delete('/accounting/fiscal/ir2/lines/:lineId', manage, controller.deleteIr2Line);
fiscalRouter.post('/accounting/fiscal/ir2/mappings', manage, controller.postIr2Mapping);
fiscalRouter.delete('/accounting/fiscal/ir2/mappings/:mappingId', manage, controller.deleteIr2Mapping);
fiscalRouter.post('/accounting/fiscal/adjustments', manage, controller.postAdjustment);
fiscalRouter.post('/accounting/fiscal/adjustments/:id/void', manage, controller.postAdjustmentVoid);
fiscalRouter.post('/accounting/fiscal/depreciation', manage, controller.postDepreciation);
fiscalRouter.post('/accounting/fiscal/depreciation/:id/void', manage, controller.postDepreciationVoid);
fiscalRouter.post('/accounting/fiscal/nondeductible-rules', manage, controller.postNondeductibleRule);

fiscalRouter.get('/accounting/fiscal/reconciliations/sales', view, controller.getSalesReconciliation);
fiscalRouter.get('/accounting/fiscal/reconciliations/purchases', view, controller.getPurchasesReconciliation);
fiscalRouter.get('/accounting/fiscal/reconciliations/itbis', view, controller.getItbisReconciliation);
fiscalRouter.get('/accounting/fiscal/reconciliations/ir2', view, controller.getIr2Reconciliation);
