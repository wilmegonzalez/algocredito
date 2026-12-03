import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './accounting.controller.js';

export const accountingRouter = Router();

// Tesorería operativa 141: cuentas bancarias ligadas al mayor, gastos y AP.
accountingRouter.get('/accounting/bank-accounts',allowPermission('accounting.view'),controller.getBankAccounts);
accountingRouter.post('/accounting/bank-accounts',allowPermission('accounting.mappings.manage'),controller.postBankAccount);
accountingRouter.get('/accounting/operational-expenses',allowPermission('accounting.view'),controller.getOperationalExpenses);
accountingRouter.post('/accounting/operational-expenses',allowPermission('accounting.journal.create'),controller.postOperationalExpense);
accountingRouter.post('/accounting/operational-expenses/:expenseId/bank-payment',allowPermission('accounting.journal.post'),controller.postOperationalExpenseBankPayment);
accountingRouter.get('/accounting/payroll-payables',allowPermission('payroll.view'),controller.getPayrollPayables);
accountingRouter.post('/accounting/payroll-periods/:periodId/bank-payment',allowPermission('payroll.approve'),allowPermission('accounting.journal.post'),controller.postPayrollBankPayment);
accountingRouter.get('/accounting/bank-statements/:statementId/matches',allowPermission('accounting.view'),controller.getIntegralStatementMatches);
accountingRouter.post('/accounting/bank-statements/:statementId/matches',allowPermission('accounting.view'),allowPermission('accounting.journal.post'),controller.postIntegralStatementMatch);
accountingRouter.post('/accounting/bank-statements/:statementId/decisions',allowPermission('accounting.view'),allowPermission('accounting.period.manage'),controller.postIntegralStatementDecision);
accountingRouter.get('/accounting/bank-statements',allowPermission('accounting.view'),controller.getIntegralBankStatements);
accountingRouter.post('/accounting/bank-statements',allowPermission('accounting.view'),allowPermission('accounting.journal.create'),controller.postIntegralBankStatement);
accountingRouter.get('/accounting/bank-reconciliations',allowPermission('accounting.view'),controller.getBankReconciliations);
accountingRouter.post('/accounting/bank-reconciliations',allowPermission('accounting.journal.create'),controller.postBankReconciliation);
accountingRouter.get('/accounting/bank-reconciliations/:reconciliationId',allowPermission('accounting.view'),controller.getBankReconciliation);
accountingRouter.post('/accounting/bank-reconciliations/:reconciliationId/matches',allowPermission('accounting.journal.post'),controller.postBankReconciliationMatch);
accountingRouter.delete('/accounting/bank-reconciliations/:reconciliationId/matches/:journalLineId',allowPermission('accounting.journal.post'),controller.deleteBankReconciliationMatch);
accountingRouter.post('/accounting/bank-reconciliations/:reconciliationId/close',allowPermission('accounting.period.manage'),controller.postBankReconciliationClose);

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
accountingRouter.delete(
  '/accounting/accounts/:accountId',
  allowPermission('accounting.accounts.manage'),
  controller.deleteAccount
);

// Configuración contable de la empresa (138).
accountingRouter.get(
  '/accounting/settings', allowPermission('accounting.view'), controller.getSettings
);
accountingRouter.post(
  '/accounting/settings/initialize',
  allowPermission('accounting.settings.manage'),
  controller.postSettingsInitialize
);
accountingRouter.put(
  '/accounting/settings',
  allowPermission('accounting.settings.manage'),
  controller.putSettings
);
accountingRouter.get(
  '/accounting/chart-templates', allowPermission('accounting.view'), controller.getChartTemplates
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
  allowPermission('accounting.period.manage'),
  controller.postPeriodClose
);
accountingRouter.post(
  '/accounting/periods/:periodId/reopen',
  // 144: reabrir es excepcional: permiso propio, motivo sensible y auditoría.
  allowPermission('accounting.period.reopen'),
  controller.postPeriodReopen
);

// Cierre blando (139): el período solo admite ajustes manuales y de apertura.
accountingRouter.post(
  '/accounting/periods/:periodId/soft-close',
  allowPermission('accounting.period.manage'),
  controller.postPeriodSoftClose
);
accountingRouter.post(
  '/accounting/periods/:periodId/soft-reopen',
  allowPermission('accounting.period.manage'),
  controller.postPeriodSoftReopen
);

// Diario general (139): Libro Diario y asientos manuales / de apertura.
accountingRouter.get(
  '/accounting/journal', allowPermission('accounting.view'), controller.getJournalBook
);
accountingRouter.get(
  '/accounting/journal-entries', allowPermission('accounting.view'), controller.getManualEntries
);
accountingRouter.get(
  '/accounting/journal-entries/:manualEntryId', allowPermission('accounting.view'), controller.getManualEntry
);
accountingRouter.post(
  '/accounting/journal-entries', allowPermission('accounting.journal.create'), controller.postManualEntry
);
accountingRouter.put(
  '/accounting/journal-entries/:manualEntryId',
  allowPermission('accounting.journal.create'),
  controller.putManualEntry
);
accountingRouter.post(
  '/accounting/journal-entries/:manualEntryId/cancel',
  allowPermission('accounting.journal.create'),
  controller.postManualEntryCancel
);
accountingRouter.post(
  '/accounting/journal-entries/:manualEntryId/post',
  allowPermission('accounting.journal.post'),
  controller.postManualEntryPost
);
// Pedir el reverso de un asiento manual: crea una solicitud, sin efecto
// contable. Lo decide otra persona (148).
accountingRouter.post(
  '/accounting/journal-entries/:manualEntryId/reverse',
  allowPermission('accounting.journal.post'),
  controller.postManualEntryReverse
);
accountingRouter.get(
  '/accounting/manual-reversal-requests',
  allowPermission('accounting.view'),
  controller.getManualReversalRequests
);
accountingRouter.get(
  '/accounting/manual-reversal-requests/:requestId',
  allowPermission('accounting.view'),
  controller.getManualReversalRequest
);
accountingRouter.post(
  '/accounting/manual-reversal-requests/:requestId/approve',
  allowPermission('accounting.journal.post'),
  controller.postManualReversalApprove
);
accountingRouter.post(
  '/accounting/manual-reversal-requests/:requestId/reject',
  allowPermission('accounting.journal.post'),
  controller.postManualReversalReject
);

// Cartera devengada (140): políticas, devengo, provisión, castigo y conciliación.
accountingRouter.get(
  '/accounting/loan-policy', allowPermission('accounting.view'), controller.getLoanPolicy
);
accountingRouter.put(
  '/accounting/loan-policy', allowPermission('accounting.settings.manage'), controller.putLoanPolicy
);
accountingRouter.put(
  '/accounting/credit-loss-policy',
  allowPermission('accounting.provision.manage'),
  controller.putCreditLossPolicy
);
accountingRouter.get(
  '/accounting/loan-accounting/runs', allowPermission('accounting.view'), controller.getLoanAccountingRuns
);
accountingRouter.post(
  '/accounting/loan-accounting/accrual-runs',
  allowPermission('accounting.accrual.run'),
  controller.postAccrualRun
);
accountingRouter.post(
  '/accounting/loan-accounting/provision-runs',
  allowPermission('accounting.provision.manage'),
  controller.postProvisionRun
);
accountingRouter.post(
  '/accounting/loans/:loanId/accounting-sync',
  allowPermission('accounting.accrual.run'),
  controller.postLoanSync
);
accountingRouter.get(
  '/accounting/charge-offs', allowPermission('accounting.view'), controller.getChargeOffs
);
accountingRouter.post(
  '/accounting/charge-offs', allowPermission('accounting.charge_off.request'), controller.postChargeOff
);
accountingRouter.post(
  '/accounting/charge-offs/:chargeOffId/approve',
  allowPermission('accounting.charge_off.approve'),
  controller.postChargeOffApprove
);
accountingRouter.post(
  '/accounting/charge-offs/:chargeOffId/reject',
  allowPermission('accounting.charge_off.approve'),
  controller.postChargeOffReject
);
accountingRouter.get(
  '/accounting/reports/portfolio-reconciliation',
  allowPermission('accounting.view'),
  controller.getPortfolioReconciliation
);
accountingRouter.get(
  '/accounting/reports/portfolio-reconciliation/loans',
  allowPermission('accounting.view'),
  controller.getPortfolioReconciliationLoans
);
accountingRouter.get(
  '/accounting/reports/portfolio-reconciliation/loans/:loanId',
  allowPermission('accounting.view'),
  controller.getPortfolioReconciliationLoan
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
