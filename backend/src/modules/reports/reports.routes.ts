import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './reports.controller.js';

export const reportsRouter = Router();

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
reportsRouter.get(
  '/reports/:reportCode/export',
  allowPermission('reports.export'),
  controller.exportDetailedReport
);
reportsRouter.get(
  '/reports/:reportCode',
  allowPermission('reports.view'),
  controller.getDetailedReport
);
