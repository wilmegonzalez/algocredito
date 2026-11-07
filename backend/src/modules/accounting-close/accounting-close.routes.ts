import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './accounting-close.controller.js';

/**
 * Cierre anual, adopción, conciliación, auditoría, retención y salud contable
 * (144). Cuelga de /accounting para compartir el módulo Contabilidad del plan.
 */
export const accountingCloseRouter = Router();

const view = allowPermission('accounting.view');

accountingCloseRouter.get('/accounting/year-end', view, controller.getYearEnd);
accountingCloseRouter.put('/accounting/year-end/settings', allowPermission('accounting.year_close'), controller.putYearEndSettings);
accountingCloseRouter.get('/accounting/year-end/preview', view, controller.getYearClosePreview);
accountingCloseRouter.post('/accounting/year-end/closes', allowPermission('accounting.year_close'), controller.postYearClose);
accountingCloseRouter.post('/accounting/year-end/closes/:id/reverse', allowPermission('accounting.year_close'), controller.postYearCloseReverse);

accountingCloseRouter.get('/accounting/adoptions', view, controller.getAdoptions);
accountingCloseRouter.post('/accounting/adoptions/integrity', allowPermission('accounting.adoption.prepare'), controller.postAdoptionIntegrity);
accountingCloseRouter.post('/accounting/adoptions', allowPermission('accounting.adoption.prepare'), controller.postAdoption);
accountingCloseRouter.post('/accounting/adoptions/:id/approve', allowPermission('accounting.adoption.approve'), controller.postAdoptionApprove);
accountingCloseRouter.post('/accounting/adoptions/:id/replay', allowPermission('accounting.adoption.approve'), controller.postAdoptionReplay);
accountingCloseRouter.post('/accounting/adoptions/:id/cancel', allowPermission('accounting.adoption.prepare'), controller.postAdoptionCancel);

accountingCloseRouter.post('/accounting/reconciliation-dashboard/runs', allowPermission('accounting.period.manage'), controller.postReconciliationRun);
accountingCloseRouter.get('/accounting/reconciliation-dashboard/latest', view, controller.getReconciliationLatest);
accountingCloseRouter.get('/accounting/health', view, controller.getHealth);

accountingCloseRouter.get('/accounting/entries/:entryId/audit', view, controller.getEntryAudit);
accountingCloseRouter.post('/accounting/entries/:entryId/supports', allowPermission('accounting.journal.create'), controller.postEntrySupport);

accountingCloseRouter.get('/accounting/retention', view, controller.getRetention);
accountingCloseRouter.put('/accounting/retention', allowPermission('accounting.retention.manage'), controller.putRetention);
