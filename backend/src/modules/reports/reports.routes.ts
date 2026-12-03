import { branchGoalOptions, governanceList, governancePropose, governanceReview, mappingPreview } from './report-governance.js';
import { listCollectionRevisions, mutateCollectionRevision } from './report-collection-revisions.js';
import { listCollectionMethods, writeCollectionMethod } from './report-collection-method.service.js';
import { Router, raw } from 'express';
import { config } from '../../core/config/environment.js';
import { downloadRiskEvidence, listRiskEvidence, proposeRiskEvidence, reviewRiskEvidence, riskEvidenceOptions, uploadRiskEvidence } from './report-risk-evidence.js';
import { respondWithReportFile } from './report-export.http.js';
import { auxiliaryControl } from './r31-auxiliary-control.service.js';
import { fiscalRegister } from './r31-fiscal-register.service.js';
import { handleNativeReport } from './r31-native-report.js';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './reports.controller.js';
import {
  decideProfitabilityMethodology, listProfitabilityMethodologies, proposeProfitabilityMethodology
} from './report-methodology.service.js';
import { enqueueReportExport, reportExportJob } from './report-jobs.service.js';

import {
  changeSchedule, createSchedule, createScheduleBatch, listSchedules, runSchedule, scheduleHistory, scheduleOptions
} from './report-schedules.service.js';

export const reportsRouter = Router();

reportsRouter.get('/accounting/reports/auxiliary-control', allowPermission('accounting.view'),
  handleNativeReport(auxiliaryControl.screen));
reportsRouter.get('/accounting/reports/auxiliary-control/export', allowPermission('accounting.view'),
  allowPermission('accounting.export'), respondWithReportFile(auxiliaryControl.file));
reportsRouter.get('/accounting/fiscal/register', allowPermission('accounting.view'), allowPermission('fiscal.view'),
  handleNativeReport(fiscalRegister.screen));
reportsRouter.get('/accounting/fiscal/register/export', allowPermission('accounting.view'), allowPermission('fiscal.view'),
  allowPermission('fiscal.reports.export'), respondWithReportFile(fiscalRegister.file));

reportsRouter.get(
  '/reports',
  allowPermission('reports.view'),
  controller.getReports
);
reportsRouter.get(
  '/reports/export',
  allowPermission('reports.export'),
  controller.getReportExport
);
reportsRouter.get(
  '/reports/catalog',
  allowPermission('reports.view'),
  controller.getReportCatalog
);
reportsRouter.get(
  '/reports/client-options',
  allowPermission('reports.view'),
  controller.getReportClients
);
const riskRead = allowPermission('reports.view');
reportsRouter.get('/reports/risk-evidence/options/:type', riskRead, riskEvidenceOptions);
reportsRouter.get('/reports/risk-evidence/records/:kind', riskRead, listRiskEvidence);
reportsRouter.post('/reports/risk-evidence/records', riskRead, proposeRiskEvidence);
reportsRouter.post('/reports/risk-evidence/:kind/upload', riskRead, raw({ type: () => true, limit: config.MAX_UPLOAD_BYTES }), uploadRiskEvidence);
reportsRouter.post('/reports/risk-evidence/:kind/:id/decision', riskRead, reviewRiskEvidence);
reportsRouter.get('/reports/risk-evidence/:kind/:id/file', riskRead, downloadRiskEvidence);
reportsRouter.get('/reports/governance/options', allowPermission('reports.view'), branchGoalOptions);
reportsRouter.get('/reports/governance/mapping-preview', allowPermission('accounting.view'), mappingPreview);
reportsRouter.get('/reports/governance/:kind/history', governanceList);
reportsRouter.post('/reports/governance/proposals', governancePropose);
reportsRouter.post('/reports/governance/:kind/:id/decision', governanceReview);
reportsRouter.get('/reports/collection-revisions', allowPermission('reports.view'), listCollectionRevisions);
reportsRouter.post('/reports/collection-revisions', allowPermission('collection-goals.manage'), mutateCollectionRevision(false));
reportsRouter.post('/reports/collection-revisions/:revisionId/decision', allowPermission('accounting.period.manage'), mutateCollectionRevision(true));

reportsRouter.get('/reports/methodologies/collections', allowPermission('reports.view'), listCollectionMethods);
reportsRouter.post('/reports/methodologies/collections', allowPermission('collection-goals.manage'), writeCollectionMethod(false));
reportsRouter.post('/reports/methodologies/collections/:version/decision', allowPermission('accounting.period.manage'), writeCollectionMethod(true));

reportsRouter.get('/reports/methodologies/profitability', allowPermission('reports.view'),
  allowPermission('accounting.view'), listProfitabilityMethodologies);
reportsRouter.post('/reports/methodologies/profitability', allowPermission('reports.view'),
  allowPermission('accounting.settings.manage'), proposeProfitabilityMethodology);
reportsRouter.post('/reports/methodologies/profitability/:methodologyId/decision', allowPermission('reports.view'),
  allowPermission('accounting.period.manage'), decideProfitabilityMethodology);

reportsRouter.get(
  '/reports/:reportCode/export',
  allowPermission('reports.export'),
  controller.exportDetailedReport
);
reportsRouter.post('/reports/:reportCode/export-jobs', allowPermission('reports.export'), enqueueReportExport);
reportsRouter.get('/reports/export-jobs/:jobId', allowPermission('reports.export'), reportExportJob);
reportsRouter.get('/reports/export-jobs/:jobId/file', allowPermission('reports.export'), reportExportJob);
reportsRouter.delete('/reports/export-jobs/:jobId', allowPermission('reports.export'), reportExportJob);
const schedulePermission = [allowPermission('reports.view'), allowPermission('reports.export')];
reportsRouter.get('/reports/schedules', schedulePermission, listSchedules);
reportsRouter.post('/reports/schedules', schedulePermission, createSchedule);
reportsRouter.post('/reports/schedules/batch', schedulePermission, createScheduleBatch);
reportsRouter.get('/reports/schedules/options', schedulePermission, scheduleOptions);
reportsRouter.get('/reports/schedules/inbox', schedulePermission, scheduleHistory);
reportsRouter.get('/reports/schedules/:scheduleId/history', schedulePermission, scheduleHistory);
reportsRouter.patch('/reports/schedules/:scheduleId', schedulePermission, changeSchedule);
reportsRouter.post('/reports/schedules/:scheduleId/run', schedulePermission, runSchedule);
reportsRouter.get(
  '/reports/:reportCode',
  allowPermission('reports.view'),
  controller.getDetailedReport
);
