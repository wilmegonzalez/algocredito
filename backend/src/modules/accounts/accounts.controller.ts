import * as businessOperations from '../business-savings/business-savings-operations.js';
import { accountsRepository } from './accounts.repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import * as bankDocuments from './bank-document.service.js';
import {retryAutoDebit} from './account-autodebit-manual-retry.service.js';
import * as bankStatements from './bank-statement.service.js';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import * as service from './accounts.service.js';
import * as enablement from './account-enablement.service.js';
import * as compliance from '../customers/client-compliance.service.js';
import * as ledger from './account-ledger.service.js';
import * as deposits from './account-deposit.service.js';
import * as operations from './account-operation.service.js';
import * as withdrawals from './account-withdrawal.service.js';
import * as statements from './account-statement.service.js';
import * as transfers from './account-transfer.service.js';
import * as loanPayments from './account-loan-payment.service.js';
import * as autoDebits from './account-autodebit.service.js';
import * as autoDebitAlerts from './account-autodebit-alerts.service.js';
import * as autoDebitExceptions from './account-autodebit-exceptions.service.js';
import * as interest from './account-interest.service.js';
import * as dashboard from './account-dashboard.service.js';
import * as movementsReport from './account-movements-report.service.js';
import * as closings from './account-closing.service.js';
import * as fees from './account-fee.service.js';
import * as bankDeposits from './account-bank-deposit.service.js';

type Result = unknown | { status: number; body: unknown };
function isStatusResult(value: unknown): value is { status: number; body: unknown } {
  return typeof value === 'object' && value !== null && 'status' in value && 'body' in value
    && typeof (value as { status: unknown }).status === 'number' && Object.keys(value).length === 2;
}
/** Una base sin la migración 160 responde 503 explícito, no un 500. */
const handle = (action: (req: Request) => Promise<Result>): RequestHandler => async (req, res, next) => {
  try {
    const result = await action(req);
    if (isStatusResult(result)) res.status(result.status).json(result.body);
    else res.json(result);
  } catch (error) {
    upgradeAware(error, next);
  }
};
/** Documentos binarios (PDF): el servicio escribe la respuesta. */
const file = (action: (req: Request, res: Response) => Promise<void>): RequestHandler => async (req, res, next) => {
  try {
    await action(req, res);
  } catch (error) {
    upgradeAware(error, next);
  }
};
function upgradeAware(error: unknown, next: NextFunction) {
  const e = error as { code?: string; message?: string };
  const declarationErrors:Record<string,string>={
    ACCOUNT_DECLARATION_INCOMPLETE:'Completa la declaración, el alcance institucional y su respaldo.',
    ACCOUNT_DECLARATION_DOCUMENT_INVALID:'Selecciona documentos válidos de esta institución.',
    ACCOUNT_DECLARATION_LEGAL_EVIDENCE_REQUIRED:'Adjunta el documento que respalda las facultades legales.',
    ACCOUNT_DECLARATION_TAX_EVIDENCE_REQUIRED:'El tratamiento sin retención requiere fundamento fiscal documental.',
    ACCOUNT_INSTITUTION_IDENTITY_REQUIRED:'Completa primero la razón social y un RNC válido de la empresa.',
    ACCOUNT_DECLARATION_NOT_CURRENT:'Revisa las fechas: la habilitación debe estar vigente.',
    ACCOUNT_PRODUCT_TYPE_UNAVAILABLE:'Este tipo de cuenta todavía no está implementado.',
    ACCOUNT_COOPERATIVE_MEMBERSHIP_REQUIRED:'La apertura de una cuenta de la cooperativa exige afiliación vigente como socio.',
    ACCOUNT_INTEREST_FISCAL_OR_AUTHORIZATION_REQUIRED:'La habilitación o el tratamiento fiscal declarado no permite esta remuneración.',
    ACCOUNT_PLATFORM_PROHIBITION:'Una suspensión o revocación explícita requiere revisión independiente.',
    ACCOUNT_INSTITUTION_ALREADY_DIRECT:'Ese RNC es el de tu propia empresa: no hace falta vincularla, opera directamente.',
    ACCOUNT_INSTITUTION_IDENTITY_CHANGED:'Los datos de la institución cambiaron. Revisa y confirma nuevamente.',
    ACCOUNT_INSTITUTION_LINK_IMMUTABLE:'Los datos de una vinculación registrada no se modifican. Retírala y registra una nueva.',
    ACCOUNT_INSTITUTION_LINK_INCOMPLETE:'Completa los datos de la institución, tu cargo y la confirmación.',
    ACCOUNT_INSTITUTION_LINK_STALE:'La vinculación cambió. Actualiza antes de continuar.',
    ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID:'La vinculación no está en un estado que permita esta acción.',
    ACCOUNT_INSTITUTION_REPRESENTATION_EVIDENCE_REQUIRED:'Adjunta el poder, acta o nombramiento que acredita tu representación.',
    ACCOUNT_INSTITUTION_SELF_REVIEW:'Quien solicita la vinculación, o un miembro de la empresa, no puede revisarla.',
    ACCOUNT_INSTITUTION_TAX_ID_INVALID:'El RNC de la institución no es válido.'
  };
  if(e.message&&declarationErrors[e.message]){next(Object.assign(new Error(declarationErrors[e.message]),{status:422,code:e.message}));return;}

  if (['42P01', '42883', '42703'].includes(e.code ?? '')
      && /customer_account|account_product|account_regulatory|tenant_terminology|client_compliance|party_affiliation|account_class_authorized|account_institution|account_effective_institution|account_movement|customer_account_hold|customer_account_deposit|customer_account_voucher|customer_account_withdrawal|customer_account_operation|customer_account_statement|customer_account_transfer|customer_account_loan_payment|customer_account_autodebit|account_autodebit|overdue_alert_minutes|account_product_interest|customer_account_interest|account_interest|_162|_163|_164|_165|_168|_169|_170|_171|_172|_173|account_type_declaration|account_enablement|_174/.test(e.message ?? '')) {
    next(Object.assign(new Error('Cuentas de Clientes requiere actualizar la base de datos. Solicita al administrador aplicar los upgrades pendientes.'),
      { status: 503, code: 'ACCOUNTS_UPGRADE_REQUIRED' }));
  } else next(error);
}

export const availability = handle(service.availability);
export const terminology = handle(service.terminology);
export const updateTerminology = handle(service.updateTerminology);
export const listProducts = handle(service.listProducts);
export const productDetail = handle(service.productDetail);
export const createProduct = handle(async req => ({ status: 201, body: await service.createProduct(req) }));
export const publishProductVersion = handle(async req => ({ status: 201, body: await service.publishProductVersion(req) }));
export const changeProductStatus = handle(service.changeProductStatus);
export const listAccounts = handle(service.listAccounts);
export const accountsSummary = handle(service.accountsSummary);
export const exportAccounts = file(async (req, res) => {
  const csv = await service.exportAccounts(req);
  res.type('text/csv; charset=utf-8')
    .setHeader('Content-Disposition', 'attachment; filename="saldos-cuentas.csv"')
    .setHeader('Cache-Control', 'no-store')
    .send(csv);
});
/** Panel de Cuentas de ahorro (2026-11-13): indicadores y series agregados en PostgreSQL, solo lectura. */
export const accountsDashboard = handle(dashboard.accountDashboard);
/** Reporte de movimientos por período (2026-11-10): resumen por tipo y archivo CSV de cada movimiento. */
export const accountMovementsSummary = handle(movementsReport.accountMovementsSummary);
/** Reporte consolidado (2026-11-10): detalle paginado con los mismos filtros que el archivo. */
export const accountMovementsDetail = handle(movementsReport.accountMovementsDetail);
export const exportAccountMovements = file(async (req, res) => {
  const csv = await movementsReport.exportAccountMovements(req);
  res.type('text/csv; charset=utf-8')
    .setHeader('Content-Disposition', 'attachment; filename="movimientos-cuentas.csv"')
    .setHeader('Cache-Control', 'no-store')
    .send(csv);
});
export const accountDetail = handle(service.accountDetail);
export const myAccounts = handle(service.myAccounts);
export const openingContext = handle(service.openingContext);
export const requestAccount = handle(service.requestAccount);
export const approveAccount = handle(service.approveAccount);
export const rejectAccount = handle(service.rejectAccount);
export const suspendAccount = handle(service.suspendAccount);
export const reactivateAccount = handle(service.reactivateAccount);
export const restrictAccount = handle(service.restrictAccount);
export const closeAccount = handle(service.closeAccount);
export const clientAccounts = handle(service.clientAccounts);
export const clientAffiliations = handle(service.clientAffiliations);
export const createAffiliation = handle(async req => ({ status: 201, body: await service.createAffiliation(req) }));
export const endAffiliation = handle(service.endAffiliation);
export const complianceReviewQueue = handle(compliance.complianceReviewQueue);
export const complianceProfile = handle(compliance.complianceProfile);
export const prepareComplianceProfile = handle(async req => ({ status: 201, body: await compliance.prepareComplianceProfile(req) }));
export const reviewComplianceProfile = handle(compliance.reviewComplianceProfile);
export const accountBalance = handle(ledger.accountBalance);
export const accountMovements = handle(ledger.accountMovements);
export const accountMovement = handle(ledger.accountMovement);
export const accountHolds = handle(ledger.accountHolds);
export const placeHold = handle(async req => ({ status: 201, body: await ledger.placeHold(req) }));
export const releaseHold = handle(ledger.releaseHold);
export const ledgerReconciliation = handle(ledger.ledgerReconciliation);
export const myAccountBalance = handle(ledger.myAccountBalance);
export const myAccountMovements = handle(ledger.myAccountMovements);
export const createDeposit = handle(async req => {
  const result = await deposits.createDeposit(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const accountDeposits = handle(deposits.accountDeposits);
export const depositContext = handle(deposits.depositContext);
export const depositDetail = handle(deposits.depositDetail);
export const depositVoucher = handle(deposits.depositVoucher);
export const createWithdrawal = handle(async req => {
  const result = await withdrawals.createWithdrawal(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const executeWithdrawal = handle(withdrawals.executeWithdrawal);
export const approveWithdrawal = handle(withdrawals.approveWithdrawal);
export const rejectWithdrawal = handle(withdrawals.rejectWithdrawal);
export const cancelWithdrawal = handle(withdrawals.cancelWithdrawal);
export const accountWithdrawals = handle(withdrawals.accountWithdrawals);
export const pendingWithdrawals = handle(withdrawals.pendingWithdrawals);
export const withdrawalContext = handle(withdrawals.withdrawalContext);
/** K5-B: firmantes, mandatos y evidencias de la empresa titular (solo lectura). */
export const businessAuthorities = handle((req: Request) => {
  const auth = authOf(req);
  return accountsRepository.withTenant(auth.tenantId, db => businessOperations.businessAuthorities(db, auth.tenantId, auth.userId,
    String(req.params.accountId)));
});
export const withdrawalDetail = handle(withdrawals.withdrawalDetail);
export const withdrawalVoucher = handle(withdrawals.withdrawalVoucher);

export const requestOperation = handle(operations.requestOperation);
export const listOperations = handle(operations.listOperations);
export const operationDetail = handle(operations.operationDetail);
export const approveOperation = handle(req => operations.decideOperation(req,'approve'));
export const rejectOperation = handle(req => operations.decideOperation(req,'reject'));
export const cancelOperation = handle(req => operations.decideOperation(req,'cancel'));
export const executeOperation = handle(operations.executeOperation);

// 168: estados de cuenta (consulta del subledger, emisión numerada, reimpresión íntegra).
export const accountStatement = handle(statements.accountStatement);
export const accountStatements = handle(statements.accountStatements);
export const issueStatement = handle(statements.issueStatement);
export const statementDetail = handle(statements.statementDetail);
export const statementPdf = file(statements.statementPdf);
export const statementExport = file(statements.statementExport);
export const myAccountStatement = handle(statements.myAccountStatement);
export const myAccountStatements = handle(statements.myAccountStatements);
export const issueMyStatement = handle(statements.issueMyStatement);
export const myStatementPdf = file(statements.myStatementPdf);

// 169: transferencias internas entre cuentas y sus reversos.
export const createTransfer = handle(async req => {
  const result = await transfers.createTransfer(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const transferContext = handle(transfers.transferContext);
export const transferDestination = handle(transfers.transferDestination);
export const accountTransfers = handle(transfers.accountTransfers);
export const pendingTransfers = handle(transfers.pendingTransfers);
export const transferDetail = handle(transfers.transferDetail);
export const transferVoucher = handle(transfers.transferVoucher);
export const approveTransfer = handle(transfers.approveTransfer);
export const rejectTransfer = handle(transfers.rejectTransfer);
export const cancelTransfer = handle(transfers.cancelTransfer);
export const requestTransferReversal = handle(async req => {
  const result = await transfers.requestTransferReversal(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const pendingTransferReversals = handle(transfers.pendingTransferReversals);
export const transferReversalDetail = handle(transfers.transferReversalDetail);
export const transferReversalVoucher = handle(transfers.transferReversalVoucher);
export const approveTransferReversal = handle(transfers.approveTransferReversal);
export const rejectTransferReversal = handle(transfers.rejectTransferReversal);
export const cancelTransferReversal = handle(transfers.cancelTransferReversal);

// 170: pagos de préstamos desde cuentas (cobro canónico con la cuenta como fuente).
export const createLoanPayment = handle(async req => {
  const result = await loanPayments.createLoanPayment(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const loanPaymentContext = handle(loanPayments.loanPaymentContext);
export const accountLoanPayments = handle(loanPayments.accountLoanPayments);
export const pendingLoanPayments = handle(loanPayments.pendingLoanPayments);
export const loanPaymentDetail = handle(loanPayments.loanPaymentDetail);
export const loanPaymentVoucher = handle(loanPayments.loanPaymentVoucher);
export const approveLoanPayment = handle(loanPayments.approveLoanPayment);
export const rejectLoanPayment = handle(loanPayments.rejectLoanPayment);
export const cancelLoanPayment = handle(loanPayments.cancelLoanPayment);

// 171: débitos automáticos de cuotas por mandato del titular (los cobra el worker).
export const autoDebitSettings = handle(autoDebits.getAutoDebitSettings);
export const saveAutoDebitSettings = handle(autoDebits.saveAutoDebitSettings);
export const autoDebitContext = handle(autoDebits.autoDebitContext);
export const createAutoDebitMandate = handle(async req => {
  const result = await autoDebits.createAutoDebitMandate(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const listAutoDebitMandates = handle(autoDebits.listAutoDebitMandates);
export const autoDebitMandateDetail = handle(autoDebits.autoDebitMandateDetail);
export const listAutoDebitExecutions = handle(autoDebits.listAutoDebitExecutions);
export const approveAutoDebitMandate = handle(req => autoDebits.transitionAutoDebitMandate(req, 'approve'));
export const rejectAutoDebitMandate = handle(req => autoDebits.transitionAutoDebitMandate(req, 'reject'));
export const suspendAutoDebitMandate = handle(req => autoDebits.transitionAutoDebitMandate(req, 'suspend'));
export const reactivateAutoDebitMandate = handle(req => autoDebits.transitionAutoDebitMandate(req, 'reactivate'));
export const revokeAutoDebitMandate = handle(req => autoDebits.transitionAutoDebitMandate(req, 'revoke'));
// 172: alertas operativas de débitos automáticos (cierre 2H-03).
export const listAutoDebitExceptions = handle(autoDebitExceptions.listAutoDebitExceptions);
export const autoDebitExceptionDetail = handle(autoDebitExceptions.autoDebitExceptionDetail);
export const addAutoDebitExceptionNote = handle(autoDebitExceptions.addAutoDebitExceptionNote);
export const listAutoDebitAlerts = handle(autoDebitAlerts.listAutoDebitAlerts);
export const autoDebitAlertDetail = handle(autoDebitAlerts.autoDebitAlertDetail);
export const acknowledgeAutoDebitAlert = handle(req => autoDebitAlerts.decideAutoDebitAlert(req, 'acknowledge'));
export const resolveAutoDebitAlert = handle(req => autoDebitAlerts.decideAutoDebitAlert(req, 'resolve'));
// 173: intereses de ahorro.
export const productInterestTerms = handle(interest.productInterestTerms);
export const requestInterestTerms = handle(async req => {
  const result = await interest.requestInterestTerms(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const pendingInterestTerms = handle(interest.pendingInterestTerms);
export const approveInterestTerms = handle(req => interest.decideInterestTerms(req, 'APPROVED'));
export const rejectInterestTerms = handle(req => interest.decideInterestTerms(req, 'REJECTED'));
export const cancelInterestTerms = handle(interest.cancelInterestTerms);
export const accountInterest = handle(interest.accountInterest);
export const accountInterestDaily = handle(interest.accountInterestDaily);
export const settleAccountInterest = handle(async req => {
  const result = await interest.settleAccountInterest(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const requestInterestReversal = handle(async req => {
  const result = await interest.requestInterestReversal(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const pendingInterestReversals = handle(interest.pendingInterestReversals);
export const approveInterestReversal = handle(req => interest.decideInterestReversal(req, 'APPROVE'));
export const rejectInterestReversal = handle(req => interest.decideInterestReversal(req, 'REJECT'));
export const cancelInterestReversal = handle(interest.cancelInterestReversal);
export const interestVoucher = handle(interest.interestVoucher);
export const interestRuns = handle(interest.interestRuns);
export const interestReconciliation = handle(interest.interestReconciliationReport);

export const enablementOverview=handle(enablement.enablementOverview);
export const saveEnablement=handle(enablement.saveEnablement);
export const updateOperatorName=handle(enablement.updateOperatorName);
export const requestInstitutionLink=handle(enablement.requestInstitutionLink);
export const withdrawInstitutionLink=handle(req=>enablement.endInstitutionLink(req,'WITHDRAWN'));
export const revokeInstitutionLink=handle(req=>enablement.endInstitutionLink(req,'REVOKED'));
export const uploadEnablementDocument=handle(enablement.uploadEnablementDocument);
export const enablementDocumentContent=file(enablement.enablementDocumentContent);

// 187: cierre de una cuenta con saldo en un paso.
export const closingContext = handle(closings.closingContext);
export const accountClosings = handle(closings.accountClosings);
export const closingDetail = handle(closings.closingDetail);
export const createClosing = handle(async req => {
  const result = await closings.createClosing(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const completeClosing = handle(closings.completeClosing);
export const cancelClosing = handle(closings.cancelClosing);

// 188: comisión de mantenimiento mensual.
export const productFeeTerms = handle(fees.productFeeTerms);
export const requestFeeTerms = handle(async req => {
  const result = await fees.requestFeeTerms(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const pendingFeeTerms = handle(fees.pendingFeeTerms);
export const approveFeeTerms = handle(req => fees.decideFeeTerms(req, 'APPROVED'));
export const rejectFeeTerms = handle(req => fees.decideFeeTerms(req, 'REJECTED'));
export const cancelFeeTerms = handle(fees.cancelFeeTerms);
export const accountFees = handle(fees.accountFees);
export const feeVoucher = handle(fees.feeVoucher);
export const requestFeeRefund = handle(async req => {
  const result = await fees.requestFeeRefund(req);
  return { status: result.replayed ? 200 : 201, body: result };
});
export const pendingFeeRefunds = handle(fees.pendingFeeRefunds);
export const approveFeeRefund = handle(req => fees.decideFeeRefund(req, 'APPROVE'));
export const rejectFeeRefund = handle(req => fees.decideFeeRefund(req, 'REJECT'));
export const cancelFeeRefund = handle(fees.cancelFeeRefund);
// 189: depósitos por transferencia bancaria y cheque.
export const bankDepositContext = handle(bankDeposits.bankDepositContext);
export const registerBankDeposit = handle(bankDeposits.registerBankDeposit);
export const accountBankDeposits = handle(bankDeposits.accountBankDeposits);
export const pendingBankDeposits = handle(bankDeposits.pendingBankDeposits);
export const bankDepositDetail = handle(bankDeposits.bankDepositDetail);
export const bankDepositVoucher = handle(bankDeposits.bankDepositVoucher);
export const confirmBankDeposit = handle(bankDeposits.confirmBankDeposit);
export const rejectBankDeposit = handle(req => bankDeposits.closeBankDeposit(req, 'REJECTED'));
export const returnBankDeposit = handle(req => bankDeposits.closeBankDeposit(req, 'RETURNED'));
export const requestBankDepositReversal = handle(bankDeposits.requestBankDepositReversal);
export const pendingBankDepositReversals = handle(bankDeposits.pendingBankDepositReversals);
export const approveBankDepositReversal = handle(req => bankDeposits.decideBankDepositReversal(req, 'APPROVE'));
export const rejectBankDepositReversal = handle(req => bankDeposits.decideBankDepositReversal(req, 'REJECT'));
export const cancelBankDepositReversal = handle(bankDeposits.cancelBankDepositReversal);

export const importBankStatement = handle(bankStatements.importStatement);
export const reviewBankStatement = handle(bankStatements.statementReview);

export const manualAutoDebitRetry = handle(retryAutoDebit);

export const listBankDocuments=handle(bankDocuments.listBankDocuments);
export const uploadBankDocument=handle(async req=>({status:201,body:await bankDocuments.uploadBankDocument(req)}));
export const archiveBankDocument=handle(bankDocuments.archiveBankDocument);
export const bankDocumentContent=bankDocuments.bankDocumentContent;
