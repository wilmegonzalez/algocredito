import type { RequestHandler } from 'express';
import * as service from './accounting.service.js';
import * as journal from './accounting-journal.service.js';
import * as manualReversal from './accounting-manual-reversal.service.js';
import * as loans from './loan-accounting.service.js';
import * as integralMatches from './integral-bank-matches.service.js';
import * as integralBank from './integral-bank-statement.service.js';
import * as operational from './operational-accounting.service.js';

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

export const getAccounts = handler(service.listAccounts);
export const getBankAccounts = handler(operational.listBankAccounts);
export const postBankAccount = handler(operational.createBankAccount, 201);
export const getOperationalExpenses = handler(operational.listExpenses);
export const postOperationalExpense = handler(operational.createExpense, 201);
export const postOperationalExpenseBankPayment = handler(operational.payExpenseFromBank, 201);
export const getPayrollPayables = handler(operational.listPayrollPayables);
export const postPayrollBankPayment = handler(operational.payPayrollFromBank, 201);
export const getIntegralStatementMatches = handler(integralMatches.getIntegralStatementMatches);
export const postIntegralStatementMatch = handler(integralMatches.proposeIntegralStatementMatch, 201);
export const postIntegralStatementDecision = handler(integralMatches.decideIntegralStatementMatch, 201);
export const getIntegralBankStatements = handler(integralBank.listIntegralStatements);
export const postIntegralBankStatement = handler(integralBank.importIntegralStatement, 201);
export const getBankReconciliations = handler(operational.listBankReconciliations);
export const postBankReconciliation = handler(operational.createBankReconciliation, 201);
export const getBankReconciliation = handler(operational.getBankReconciliation);
export const postBankReconciliationMatch = handler(operational.matchBankMovement, 201);
export const deleteBankReconciliationMatch = handler(operational.unmatchBankMovement);
export const postBankReconciliationClose = handler(operational.closeBankReconciliation);
export const postAccount = handler(service.createAccount, 201);
export const patchAccount = handler(service.updateAccount);
export const deleteAccount = handler(service.deleteAccount);

export const getSettings = handler(service.getSettings);
export const postSettingsInitialize = handler(service.initializeSettings, 201);
export const putSettings = handler(service.updateSettings);
export const getChartTemplates = handler(service.listChartTemplates);

export const getPeriods = handler(service.listPeriods);
export const postPeriodClose = handler(service.closePeriod);
export const postPeriodReopen = handler(service.reopenPeriod);

export const getMappings = handler(service.listMappings);
export const putMapping = handler(service.saveMapping, 201);
export const getAccountRoles = handler(service.listAccountRoles);
export const putAccountRole = handler(service.saveAccountRole, 201);
export const getEvents = handler(service.listEvents);

export const getEntries = handler(service.listEntries);
export const getEntry = handler(service.entryDetail);

export const getUnmapped = handler(service.listUnmapped);
export const postUnmappedResolve = handler(service.resolveUnmapped);

export const getUnaccountedReport = handler(service.unaccountedOperations);
export const getReconciliationReport = handler(service.reconciliation);
export const getLoanReconciliationReport = handler(service.loanReconciliation);
export const getCashReconciliationReport = handler(service.cashReconciliation);
export const getTrialBalance = handler(service.trialBalance);
export const getGeneralLedger = handler(service.generalLedger);
export const getPeriodPreflight = handler(service.periodPreflight);
export const getPeriodTransitions = handler(service.periodTransitions);
export const getSummaryReport = handler(service.report);

// Diario general (139).
export const getJournalBook = handler(journal.journalBook);
export const getManualEntries = handler(journal.listManualEntries);
export const getManualEntry = handler(journal.manualEntryDetail);
export const postManualEntry = handler(journal.createManualEntry, 201);
export const putManualEntry = handler(journal.updateManualEntry);
export const postManualEntryCancel = handler(journal.cancelManualEntry);
export const postManualEntryPost = handler(journal.postManualEntry);
// Desde la 148 pedir el reverso de un asiento manual deja una solicitud: lo
// aprueba otra persona y entonces se ejecuta el reverso canónico.
export const postManualEntryReverse = handler(manualReversal.requestManualReversal, 201);
export const getManualReversalRequests = handler(manualReversal.listManualReversalRequests);
export const getManualReversalRequest = handler(manualReversal.manualReversalRequestDetail);
export const postManualReversalApprove = handler(manualReversal.approveManualReversal);
export const postManualReversalReject = handler(manualReversal.rejectManualReversal);
export const postPeriodSoftClose = handler(journal.softClosePeriod);
export const postPeriodSoftReopen = handler(journal.softReopenPeriod);

// Cartera devengada (140).
export const getLoanPolicy = handler(loans.getLoanPolicy);
export const putLoanPolicy = handler(loans.putLoanPolicy, 201);
export const putCreditLossPolicy = handler(loans.putCreditLossPolicy, 201);
export const getLoanAccountingRuns = handler(loans.listLoanAccountingRuns);
export const postAccrualRun = handler((req) => {
  req.body = { kind: 'ACCRUAL' };
  return loans.postLoanAccountingRun(req);
}, 202);
export const postProvisionRun = handler((req) => {
  req.body = { kind: 'PROVISION' };
  return loans.postLoanAccountingRun(req);
}, 202);
export const postLoanSync = handler(loans.postLoanSync);
export const getChargeOffs = handler(loans.listChargeOffs);
export const postChargeOff = handler(loans.requestChargeOff, 201);
export const postChargeOffApprove = handler(loans.approveChargeOff);
export const postChargeOffReject = handler(loans.rejectChargeOff);
export const getPortfolioReconciliation = handler(loans.portfolioReconciliation);
export const getPortfolioReconciliationLoans = handler(loans.portfolioReconciliationLoans);
export const getPortfolioReconciliationLoan = handler(loans.portfolioReconciliationLoan);

export const getExports = handler(service.listExports);
export const postExport = handler(service.createExport, 201);

export const getExportDownload: RequestHandler = async (req, res, next) => {
  try {
    const { csv } = await service.downloadExport(req) as { csv: string };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="contabilidad-${req.params.batchId}.csv"`
    );
    res.send(csv);
  } catch (error) {
    next(error);
  }
};
