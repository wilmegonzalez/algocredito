import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import { exportAuditLogs } from './audit.service.js';
import * as controller from './audit.controller.js';

export const auditRouter = Router();

auditRouter.get('/audit-logs/export', allowPermission('audit.view'), allowPermission('reports.export'), exportAuditLogs);
auditRouter.get('/audit-logs', allowPermission('audit.view'), controller.getAuditLogs);
auditRouter.get(
  '/users/:userId/audit-logs',
  allowPermission('audit.view'),
  controller.getUserAuditLogs
);
auditRouter.get(
  '/loans/:loanId/audit',
  allowPermission('loans.audit.view'),
  controller.getLoanAuditLogs
);
