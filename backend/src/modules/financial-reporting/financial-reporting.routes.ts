import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './financial-reporting.controller.js';

/**
 * Estados financieros (143). Cuelgan de /accounting para compartir el módulo
 * Contabilidad del plan. Solo leen el diario asentado; la configuración es de
 * mapeos de presentación.
 */
export const financialReportingRouter = Router();

const view = allowPermission('accounting.view');
const manage = allowPermission('accounting.mappings.manage');
const exporting = allowPermission('accounting.export');

financialReportingRouter.get('/accounting/financial-reporting/configuration', view, controller.getConfiguration);
financialReportingRouter.post('/accounting/financial-reporting/lines', manage, controller.postReportLine);
financialReportingRouter.patch('/accounting/financial-reporting/lines/:id', manage, controller.patchReportLine);
financialReportingRouter.post('/accounting/financial-reporting/mappings', manage, controller.postMapping);
financialReportingRouter.delete('/accounting/financial-reporting/mappings/:id', manage, controller.deleteMapping);
financialReportingRouter.post('/accounting/financial-reporting/cash-flow-rules', manage, controller.postCashFlowRule);
financialReportingRouter.delete('/accounting/financial-reporting/cash-flow-rules/:id', manage, controller.deleteCashFlowRule);
financialReportingRouter.post('/accounting/financial-reporting/cash-equivalents', manage, controller.postCashEquivalent);
financialReportingRouter.delete('/accounting/financial-reporting/cash-equivalents/:id', manage, controller.deleteCashEquivalent);

financialReportingRouter.get('/accounting/financial-statements/accounts/:accountId/lines', view, controller.getAccountLines);
financialReportingRouter.get('/accounting/financial-statements/:statement/export', exporting, controller.getStatementExport);
financialReportingRouter.get('/accounting/financial-statements/:statement/lines/:lineId/accounts', view, controller.getLineAccounts);
financialReportingRouter.get('/accounting/financial-statements/:statement', view, controller.getStatement);
