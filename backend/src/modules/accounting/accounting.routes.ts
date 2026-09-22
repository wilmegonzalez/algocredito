import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './accounting.controller.js';

export const accountingRouter = Router();

accountingRouter.get(
  '/accounting/accounts', allowPermission('accounting.view'), controller.getAccounts
);
accountingRouter.post(
  '/accounting/accounts',
  allowPermission('accounting.accounts.manage'),
  controller.postAccount
);
accountingRouter.patch(
  '/accounting/accounts/:accountId',
  allowPermission('accounting.accounts.manage'),
  controller.patchAccount
);

accountingRouter.get(
  '/accounting/periods', allowPermission('accounting.view'), controller.getPeriods
);
accountingRouter.get(
  '/accounting/periods/:periodId/preflight',
  allowPermission('accounting.view'),
  controller.getPeriodPreflight
);
accountingRouter.get(
  '/accounting/periods/:periodId/transitions',
  allowPermission('accounting.view'),
  controller.getPeriodTransitions
);
accountingRouter.post(
  '/accounting/periods/:periodId/close',
  allowPermission('accounting.periods.manage'),
  controller.postPeriodClose
);
accountingRouter.post(
  '/accounting/periods/:periodId/reopen',
  allowPermission('accounting.periods.manage'),
  controller.postPeriodReopen
);

accountingRouter.get(
  '/accounting/mappings', allowPermission('accounting.view'), controller.getMappings
);
accountingRouter.put(
  '/accounting/mappings',
  allowPermission('accounting.mappings.manage'),
  controller.putMapping
);

accountingRouter.get(
  '/accounting/account-roles', allowPermission('accounting.view'), controller.getAccountRoles
);
accountingRouter.put(
  '/accounting/account-roles',
  allowPermission('accounting.mappings.manage'),
  controller.putAccountRole
);
accountingRouter.get(
  '/accounting/events', allowPermission('accounting.view'), controller.getEvents
);
accountingRouter.get(
  '/accounting/entries/report', allowPermission('accounting.view'), controller.getSummaryReport
);
accountingRouter.get(
  '/accounting/entries', allowPermission('accounting.view'), controller.getEntries
);
accountingRouter.get(
  '/accounting/entries/:entryId', allowPermission('accounting.view'), controller.getEntry
);

accountingRouter.get(
  '/accounting/unmapped', allowPermission('accounting.view'), controller.getUnmapped
);
accountingRouter.post(
  '/accounting/unmapped/:unmappedId/resolve',
  allowPermission('accounting.unmapped.resolve'),
  controller.postUnmappedResolve
);

accountingRouter.get(
  '/accounting/reports/unaccounted',
  allowPermission('accounting.view'),
  controller.getUnaccountedReport
);
accountingRouter.get(
  '/accounting/reports/reconciliation',
  allowPermission('accounting.view'),
  controller.getReconciliationReport
);
accountingRouter.get(
  '/accounting/reports/loans-reconciliation',
  allowPermission('accounting.view'),
  controller.getLoanReconciliationReport
);
accountingRouter.get(
  '/accounting/reports/cash-reconciliation',
  allowPermission('accounting.view'),
  controller.getCashReconciliationReport
);
accountingRouter.get(
  '/accounting/reports/trial-balance',
  allowPermission('accounting.view'),
  controller.getTrialBalance
);
accountingRouter.get(
  '/accounting/ledger',
  allowPermission('accounting.view'),
  controller.getGeneralLedger
);

accountingRouter.get(
  '/accounting/exports', allowPermission('accounting.export'), controller.getExports
);
accountingRouter.post(
  '/accounting/exports', allowPermission('accounting.export'), controller.postExport
);
accountingRouter.get(
  '/accounting/exports/:batchId/download',
  allowPermission('accounting.export'),
  controller.getExportDownload
);
