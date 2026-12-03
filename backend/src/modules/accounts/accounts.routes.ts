import { bankInterest, bankInterestReceipt } from './interest-bank.service.js';
import { requireAccountLicense } from './account-license.js';
import express, { Router } from 'express';
import { accountReadScope, accountWriteScope } from './account-portfolio-scope.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import { config } from '../../core/config/environment.js';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import { respondWithReportFile } from '../reports/report-export.http.js';
import { externalInterestPreparation, externalInterestPreparationReceipt } from './external-interest-preparation.js';
import { externalCashInterest, externalCashQueue, externalCashReceipt } from './external-cash-interest.service.js';
import * as controller from './accounts.controller.js';

/**
 * Cuentas de Clientes: infraestructura (160), seguridad (161), subledger con
 * consultas de saldo, historial y retenciones (162), depósitos (163) y retiros
 * en efectivo (164) integrados con Caja y Contabilidad, estados de cuenta (168,
 * solo documentos), transferencias internas entre cuentas (169, sin Caja) y
 * pagos de préstamos desde cuentas (170): el cobro canónico de Préstamos con la
 * cuenta del titular como fuente de fondos, y débitos automáticos de cuotas (171):
 * mandatos del titular que cobra el worker con ese mismo cobro, e intereses de
 * ahorro (173): condiciones por producto con aprobación de otra persona, consulta
 * por cuenta, liquidación anticipada antes de cerrar y reversos con aprobación. El
 * devengo y la acreditación periódicos los hace solo el worker. No existe ninguna
 * ruta de comisiones, pagos mixtos ni ejecución manual de débitos.
 */
export const accountsRouter = Router();
const bankEvidenceRead=allowAnyPermission('accounts.view','accounting.view');
const bankEvidenceWrite=allowAnyPermission('accounts.deposits.create','accounts.deposits.approve','accounting.journal.create','accounting.journal.post');
accountsRouter.get('/accounts/bank-documents/:targetType/:targetId',bankEvidenceRead,controller.listBankDocuments);
accountsRouter.post('/accounts/bank-documents/:targetType/:targetId',bankEvidenceWrite,express.raw({type:['application/pdf','image/jpeg','image/png'],limit:config.MAX_UPLOAD_BYTES}),requireAccountLicense, controller.uploadBankDocument);
accountsRouter.get('/accounts/bank-documents/:targetType/:targetId/:documentId/content',bankEvidenceRead,controller.bankDocumentContent);
accountsRouter.post('/accounts/bank-documents/:targetType/:targetId/:documentId/archive',bankEvidenceWrite,requireAccountLicense, controller.archiveBankDocument);
const view = allowPermission('accounts.view');
const scope = {
  accountId: accountReadScope('accountId'), depositId: accountReadScope('depositId'),
  withdrawalId: accountReadScope('withdrawalId'), transferId: accountReadScope('transferId'),
  reversalId: accountReadScope('reversalId'), loanPaymentId: accountReadScope('loanPaymentId'),
  statementId: accountReadScope('statementId'), operationId: accountReadScope('operationId'),
  postingId: accountReadScope('postingId'), closingId: accountReadScope('closingId'),
  chargeId: accountReadScope('chargeId'), bankDepositId: accountReadScope('bankDepositId')
};
const write = {
  account: accountWriteScope('account'), withdrawal: accountWriteScope('withdrawal'), transfer: accountWriteScope('transfer'),
  transferForReversal: accountWriteScope('transferForReversal'), transferReversal: accountWriteScope('transferReversal'),
  loanPayment: accountWriteScope('loanPayment'), operation: accountWriteScope('operation'), posting: accountWriteScope('posting'),
  interestReversal: accountWriteScope('interestReversal'), closing: accountWriteScope('closing'),
  feeCharge: accountWriteScope('feeCharge'), feeRefund: accountWriteScope('feeRefund'),
  bankDeposit: accountWriteScope('bankDeposit'), bankReversal: accountWriteScope('bankReversal')
};
// Cuentas propias (161): solo autenticación; la titularidad la decide el vínculo confirmado.
accountsRouter.get('/me/accounts', controller.myAccounts);
accountsRouter.get('/me/accounts/:accountId/balance', controller.myAccountBalance);
accountsRouter.get('/me/accounts/:accountId/movements', controller.myAccountMovements);
accountsRouter.get('/me/accounts/:accountId/statement', controller.myAccountStatement);
accountsRouter.get('/me/accounts/:accountId/statements', controller.myAccountStatements);
accountsRouter.post('/me/accounts/:accountId/statements', requireAccountLicense, controller.issueMyStatement);
accountsRouter.get('/me/accounts/:accountId/statements/:statementId/pdf', controller.myStatementPdf);
accountsRouter.get('/accounts/enablement',view,controller.enablementOverview);
accountsRouter.post('/accounts/enablement/institution',allowPermission('organization.manage'),authRateLimiter,requireAccountLicense, controller.requestInstitutionLink);
accountsRouter.post('/accounts/enablement/institution/:linkId/retract',allowPermission('organization.manage'),authRateLimiter,requireAccountLicense, controller.withdrawInstitutionLink);
accountsRouter.post('/accounts/enablement/institution/:linkId/revoke',allowPermission('organization.manage'),authRateLimiter,requireAccountLicense, controller.revokeInstitutionLink);
accountsRouter.post('/accounts/enablement/operator-name',allowPermission('organization.manage'),authRateLimiter,requireAccountLicense, controller.updateOperatorName);
accountsRouter.post('/accounts/enablement/:productType',allowPermission('organization.manage'),authRateLimiter,requireAccountLicense, controller.saveEnablement);
accountsRouter.post('/accounts/enablement-documents',allowPermission('organization.manage'),express.raw({type:['application/pdf','image/jpeg','image/png'],limit:config.MAX_UPLOAD_BYTES}),requireAccountLicense, controller.uploadEnablementDocument);
accountsRouter.get('/accounts/enablement-documents/:documentId/content',view,controller.enablementDocumentContent);
accountsRouter.get('/accounts/availability', view, controller.availability);
accountsRouter.get('/accounts/terminology', allowAnyPermission('accounts.view', 'clients.view'), controller.terminology);
accountsRouter.put('/accounts/terminology', allowPermission('organization.manage'), requireAccountLicense, controller.updateTerminology);
accountsRouter.get('/accounts/opening-context', allowPermission('accounts.open'), allowPermission('clients.view'), controller.openingContext);
accountsRouter.get('/accounts/products', view, controller.listProducts);
accountsRouter.get('/accounts/products/:productId', view, controller.productDetail);
accountsRouter.post('/accounts/products', allowPermission('accounts.products.manage'), requireAccountLicense, controller.createProduct);
accountsRouter.post('/accounts/products/:productId/versions', allowPermission('accounts.products.manage'), requireAccountLicense, controller.publishProductVersion);
accountsRouter.post('/accounts/products/:productId/status', allowPermission('accounts.products.manage'), requireAccountLicense, controller.changeProductStatus);
accountsRouter.get('/accounts', view, controller.listAccounts);
// Reporte de saldos: totales por moneda y archivo del mismo conjunto filtrado del listado.
accountsRouter.get('/accounts/summary', view, controller.accountsSummary);
accountsRouter.get('/accounts/export', view, allowPermission('reports.export'), controller.exportAccounts);
accountsRouter.get('/accounts/dashboard', view, controller.accountsDashboard);
accountsRouter.get('/accounts/movements/summary', view, controller.accountMovementsSummary);
accountsRouter.get('/accounts/movements/detail', view, controller.accountMovementsDetail);
accountsRouter.get('/accounts/movements/export', view, allowPermission('reports.export'), controller.exportAccountMovements);
accountsRouter.post('/accounts', allowPermission('accounts.open'), allowPermission('clients.view'), requireAccountLicense, controller.requestAccount);
accountsRouter.get('/accounts/ledger/reconciliation', view, allowPermission('accounting.view'), controller.ledgerReconciliation);
accountsRouter.get('/accounts/deposits/:depositId', view, scope.depositId, controller.depositDetail);
accountsRouter.get('/accounts/deposits/:depositId/voucher', view, scope.depositId, controller.depositVoucher);
accountsRouter.get('/accounts/closings/:closingId', view, scope.closingId, controller.closingDetail);
accountsRouter.post('/accounts/closings/:closingId/complete', allowPermission('accounts.manage'), write.closing, requireAccountLicense, controller.completeClosing);
accountsRouter.post('/accounts/closings/:closingId/cancel', allowPermission('accounts.manage'), write.closing, requireAccountLicense, controller.cancelClosing);
accountsRouter.get('/accounts/withdrawals/pending',
  allowAnyPermission('accounts.withdrawals.approve', 'accounts.withdrawals.reject'), controller.pendingWithdrawals);
accountsRouter.get('/accounts/withdrawals/:withdrawalId', view, scope.withdrawalId, controller.withdrawalDetail);
accountsRouter.get('/accounts/withdrawals/:withdrawalId/voucher', view, scope.withdrawalId, controller.withdrawalVoucher);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/approve', allowPermission('accounts.withdrawals.approve'), write.withdrawal, requireAccountLicense, controller.approveWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/reject', allowPermission('accounts.withdrawals.reject'), write.withdrawal, requireAccountLicense, controller.rejectWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/cancel',
  allowAnyPermission('accounts.withdrawals.request', 'accounts.withdrawals.execute'), write.withdrawal, requireAccountLicense, controller.cancelWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/execute', allowPermission('accounts.withdrawals.execute'), write.withdrawal, requireAccountLicense, controller.executeWithdrawal);
accountsRouter.get('/accounts/transfers/pending', allowPermission('accounts.transfers.approve'), controller.pendingTransfers);
accountsRouter.get('/accounts/transfers/:transferId', view, scope.transferId, controller.transferDetail);
accountsRouter.get('/accounts/transfers/:transferId/voucher', view, scope.transferId, controller.transferVoucher);
accountsRouter.post('/accounts/transfers/:transferId/approve', allowPermission('accounts.transfers.approve'), write.transfer, requireAccountLicense, controller.approveTransfer);
accountsRouter.post('/accounts/transfers/:transferId/reject', allowPermission('accounts.transfers.approve'), write.transfer, requireAccountLicense, controller.rejectTransfer);
accountsRouter.post('/accounts/transfers/:transferId/cancel', allowPermission('accounts.transfers.create'), write.transfer, requireAccountLicense, controller.cancelTransfer);
accountsRouter.post('/accounts/transfers/:transferId/reversals', allowPermission('accounts.reversals.request'), write.transferForReversal, requireAccountLicense, controller.requestTransferReversal);
// 171: débitos automáticos de cuotas (antes de las rutas con :accountId).
accountsRouter.get('/accounts/autodebit/settings', view, controller.autoDebitSettings);
accountsRouter.put('/accounts/autodebit/settings', allowPermission('accounts.autodebit.configure'), requireAccountLicense, controller.saveAutoDebitSettings);
accountsRouter.get('/accounts/autodebit/context', allowAnyPermission('accounts.autodebit.manage', 'accounts.autodebit.approve'),
  controller.autoDebitContext);
accountsRouter.get('/accounts/autodebit/mandates', view, controller.listAutoDebitMandates);
accountsRouter.post('/accounts/autodebit/mandates', allowPermission('accounts.autodebit.manage'), requireAccountLicense, controller.createAutoDebitMandate);
accountsRouter.get('/accounts/autodebit/mandates/:mandateId', view, controller.autoDebitMandateDetail);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/approve', allowPermission('accounts.autodebit.approve'), requireAccountLicense, controller.approveAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/reject', allowPermission('accounts.autodebit.approve'), requireAccountLicense, controller.rejectAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/suspend', allowPermission('accounts.autodebit.manage'), requireAccountLicense, controller.suspendAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/reactivate',
  allowAnyPermission('accounts.autodebit.approve', 'accounts.autodebit.manage'), requireAccountLicense, controller.reactivateAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/revoke', allowPermission('accounts.autodebit.manage'), requireAccountLicense, controller.revokeAutoDebitMandate);
accountsRouter.get('/accounts/autodebit/executions', view, controller.listAutoDebitExecutions);
// Excepciones de débitos automáticos: consulta y seguimiento. No cobran ni reintentan;
// Seguimiento y recuperación;191 añade un adicional mediante el runner canónico.
accountsRouter.get('/accounts/autodebit/exceptions', view, controller.listAutoDebitExceptions);
accountsRouter.get('/accounts/autodebit/exceptions/:executionId', view, controller.autoDebitExceptionDetail);
accountsRouter.post('/accounts/autodebit/exceptions/:executionId/retry', allowPermission('accounts.autodebit.approve'), allowPermission('accounts.loan-payments.create'), requireAccountLicense, controller.manualAutoDebitRetry);
accountsRouter.post('/accounts/autodebit/exceptions/:executionId/notes', allowPermission('accounts.autodebit.manage'),
  requireAccountLicense, controller.addAutoDebitExceptionNote);
// 172: alertas operativas de débitos automáticos. Reconocer o atender no cobra ni reintenta.
accountsRouter.get('/accounts/autodebit/alerts', view, controller.listAutoDebitAlerts);
accountsRouter.get('/accounts/autodebit/alerts/:alertId', view, controller.autoDebitAlertDetail);
accountsRouter.post('/accounts/autodebit/alerts/:alertId/acknowledge', allowPermission('accounts.autodebit.manage'),
  requireAccountLicense, controller.acknowledgeAutoDebitAlert);
accountsRouter.post('/accounts/autodebit/alerts/:alertId/resolve', allowPermission('accounts.autodebit.manage'),
  requireAccountLicense, controller.resolveAutoDebitAlert);
// 173: intereses de ahorro (antes de las rutas con :accountId).
const interestDecide = allowPermission('accounts.interest.approve');
// Administrative preparation only. There is no execution endpoint.
for (const [path, kind] of [
  ['/accounts/interest-external-policy', 'POLICY'],
  ['/accounts/products/:productId/interest-external', 'PRODUCT'],
  ['/accounts/:accountId/interest/external-preparations', 'REQUEST']
] as const) {
  const readScope = kind === 'REQUEST' ? [scope.accountId] : [];
  const writeScope = kind === 'REQUEST' ? [write.account] : [];
  accountsRouter.get(path, view, allowAnyPermission('accounts.interest.manage', 'accounts.interest.approve'),
    ...readScope, externalInterestPreparation(kind, 'list'));
  accountsRouter.post(path, view, allowPermission('accounts.interest.manage'), ...writeScope,
    requireAccountLicense, externalInterestPreparation(kind, 'propose'));
  accountsRouter.post(path + '/:preparationId/decision', view, allowPermission('accounts.interest.approve'), ...writeScope,
    requireAccountLicense, externalInterestPreparation(kind, 'decide'));
}
accountsRouter.get('/accounts/:accountId/interest/external-preparations/:preparationId/receipt', view,
  allowAnyPermission('accounts.interest.manage', 'accounts.interest.approve'), scope.accountId,
  respondWithReportFile(externalInterestPreparationReceipt));
accountsRouter.get('/accounts/products/:productId/interest-cash-rules', view,
  allowAnyPermission('accounting.mappings.manage','accounts.interest.approve'), externalCashInterest('rules'));
accountsRouter.post('/accounts/products/:productId/interest-cash-rules', view,
  allowPermission('accounting.mappings.manage'), allowPermission('fiscal.manage'), requireAccountLicense, externalCashInterest('propose'));
accountsRouter.post('/accounts/products/:productId/interest-cash-rules/:operationId/decision', view,
  interestDecide, allowPermission('fiscal.manage'), requireAccountLicense, externalCashInterest('decide'));

const operateExternalCash = [allowPermission('cash.movements.create'), allowPermission('cash.sessions.operate')];
const seeExternalCash = allowAnyPermission('accounts.interest.manage','accounts.interest.approve','accounts.interest.reverse','cash.movements.create');
accountsRouter.get('/accounts/interest-cash-queue', view, ...operateExternalCash, externalCashQueue);
accountsRouter.get('/accounts/:accountId/interest/external-cash', view, scope.accountId, seeExternalCash, externalCashInterest('activity'));
accountsRouter.get('/accounts/:accountId/interest/external-cash/:operationId/receipt', view, scope.accountId,
  seeExternalCash, respondWithReportFile(externalCashReceipt));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/reserve', view, interestDecide,
  write.account, requireAccountLicense, externalCashInterest('reserve'));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/cancel', view, interestDecide,
  write.account, requireAccountLicense, externalCashInterest('cancel'));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/pay', view, ...operateExternalCash,
  write.account, requireAccountLicense, externalCashInterest('pay'));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/request-return', view, allowPermission('accounts.interest.reverse'),
  write.account, requireAccountLicense, externalCashInterest('request-return'));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/approve-return', view, interestDecide, allowPermission('cash.movements.reverse'),
  write.account, requireAccountLicense, externalCashInterest('approve-return'));
accountsRouter.post('/accounts/:accountId/interest/external-cash/:operationId/return', view, ...operateExternalCash,
  write.account, requireAccountLicense, externalCashInterest('return'));

const bankRules = '/accounts/products/:productId/interest-bank-rules';
accountsRouter.get(bankRules,view,allowAnyPermission('accounting.mappings.manage','accounts.interest.approve'),externalCashInterest('rules','BANK_TRANSFER'));
accountsRouter.post(bankRules,view,allowPermission('accounting.mappings.manage'),allowPermission('fiscal.manage'),requireAccountLicense,externalCashInterest('propose','BANK_TRANSFER'));
accountsRouter.post(bankRules+'/:operationId/decision',view,interestDecide,allowPermission('fiscal.manage'),requireAccountLicense,externalCashInterest('decide','BANK_TRANSFER'));

const bankInterestPath = '/accounts/:accountId/interest/external-bank';
const bankReviewer=allowPermission('accounting.journal.post');
const bankManager=allowPermission('accounts.interest.manage');
accountsRouter.get(bankInterestPath,view,scope.accountId,allowAnyPermission('accounts.interest.manage','accounts.interest.approve',
  'accounts.interest.reverse','accounting.journal.post'),bankInterest('list'));
accountsRouter.get(bankInterestPath+'/:operationId/receipt',view,scope.accountId,allowAnyPermission('accounts.interest.manage',
  'accounts.interest.approve','accounting.journal.post'),respondWithReportFile(bankInterestReceipt));
accountsRouter.post(bankInterestPath+'/beneficiaries',view,bankManager,write.account,requireAccountLicense,bankInterest('beneficiary'));
accountsRouter.post(bankInterestPath+'/beneficiaries/:operationId/approve',view,interestDecide,write.account,requireAccountLicense,bankInterest('approve-beneficiary'));
accountsRouter.post(bankInterestPath,view,interestDecide,write.account,requireAccountLicense,bankInterest('prepare'));
accountsRouter.post(bankInterestPath+'/:operationId/command',view,allowAnyPermission('accounts.interest.approve','accounts.interest.reverse',
  'accounting.journal.post'),write.account,requireAccountLicense,bankInterest('command'));
accountsRouter.post(bankInterestPath+'/:operationId/observe',view,bankReviewer,write.account,requireAccountLicense,bankInterest('observe'));
accountsRouter.post(bankInterestPath+'/:operationId/apply',view,bankReviewer,write.account,requireAccountLicense,bankInterest('apply'));

accountsRouter.get('/accounts/products/:productId/interest-terms', view, controller.productInterestTerms);
accountsRouter.post('/accounts/products/:productId/interest-terms', allowPermission('accounts.interest.manage'), requireAccountLicense, controller.requestInterestTerms);
accountsRouter.get('/accounts/interest-terms/pending', allowAnyPermission('accounts.interest.approve', 'accounts.interest.manage'),
  controller.pendingInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/approve', interestDecide, requireAccountLicense, controller.approveInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/reject', interestDecide, requireAccountLicense, controller.rejectInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/cancel', allowPermission('accounts.interest.manage'), requireAccountLicense, controller.cancelInterestTerms);
// 188: comisión de mantenimiento mensual (tarifas y devoluciones con aprobación de otra persona).
const feeDecide = allowPermission('accounts.fees.approve');
accountsRouter.get('/accounts/products/:productId/fee-terms', view, controller.productFeeTerms);
accountsRouter.post('/accounts/products/:productId/fee-terms', allowPermission('accounts.fees.manage'), requireAccountLicense, controller.requestFeeTerms);
accountsRouter.get('/accounts/fee-terms/pending', allowAnyPermission('accounts.fees.approve', 'accounts.fees.manage'), controller.pendingFeeTerms);
accountsRouter.post('/accounts/fee-terms/:termsId/approve', feeDecide, requireAccountLicense, controller.approveFeeTerms);
accountsRouter.post('/accounts/fee-terms/:termsId/reject', feeDecide, requireAccountLicense, controller.rejectFeeTerms);
accountsRouter.post('/accounts/fee-terms/:termsId/cancel', allowPermission('accounts.fees.manage'), requireAccountLicense, controller.cancelFeeTerms);
accountsRouter.get('/accounts/fee-charges/:chargeId/voucher', view, scope.chargeId, controller.feeVoucher);
accountsRouter.post('/accounts/fee-charges/:chargeId/refunds', allowPermission('accounts.fees.manage'), write.feeCharge, requireAccountLicense, controller.requestFeeRefund);
accountsRouter.get('/accounts/fee-refunds/pending', allowAnyPermission('accounts.fees.approve', 'accounts.fees.manage'), controller.pendingFeeRefunds);
accountsRouter.post('/accounts/fee-refunds/:refundId/approve', feeDecide, write.feeRefund, requireAccountLicense, controller.approveFeeRefund);
accountsRouter.post('/accounts/fee-refunds/:refundId/reject', feeDecide, write.feeRefund, requireAccountLicense, controller.rejectFeeRefund);
accountsRouter.post('/accounts/fee-refunds/:refundId/cancel', allowPermission('accounts.fees.manage'), write.feeRefund, requireAccountLicense, controller.cancelFeeRefund);
// 189: depósitos por transferencia bancaria y cheque. Registrar no acredita: otra persona confirma en el banco.
const bankConfirm = allowPermission('accounts.deposits.approve');
accountsRouter.post('/accounts/bank-statements', bankConfirm, requireAccountLicense, controller.importBankStatement);
accountsRouter.get('/accounts/bank-statements/:statementId', bankConfirm, controller.reviewBankStatement);
accountsRouter.get('/accounts/bank-deposits/pending', allowAnyPermission('accounts.deposits.approve', 'accounts.deposits.create'),
  controller.pendingBankDeposits);
accountsRouter.get('/accounts/bank-deposits/:bankDepositId', view, scope.bankDepositId, controller.bankDepositDetail);
accountsRouter.get('/accounts/bank-deposits/:bankDepositId/voucher', view, scope.bankDepositId, controller.bankDepositVoucher);
accountsRouter.post('/accounts/bank-deposits/:bankDepositId/confirm', bankConfirm, write.bankDeposit, requireAccountLicense, controller.confirmBankDeposit);
accountsRouter.post('/accounts/bank-deposits/:bankDepositId/reject', allowAnyPermission('accounts.deposits.approve', 'accounts.deposits.create'),
  write.bankDeposit, requireAccountLicense, controller.rejectBankDeposit);
accountsRouter.post('/accounts/bank-deposits/:bankDepositId/return', bankConfirm, write.bankDeposit, requireAccountLicense, controller.returnBankDeposit);
accountsRouter.post('/accounts/bank-deposits/:bankDepositId/reversals', allowPermission('accounts.reversals.request'), write.bankDeposit,
  requireAccountLicense, controller.requestBankDepositReversal);
accountsRouter.get('/accounts/bank-deposit-reversals/pending', allowAnyPermission('accounts.reversals.approve', 'accounts.reversals.request'),
  controller.pendingBankDepositReversals);
accountsRouter.post('/accounts/bank-deposit-reversals/:bankReversalId/approve', allowPermission('accounts.reversals.approve'),
  write.bankReversal, requireAccountLicense, controller.approveBankDepositReversal);
accountsRouter.post('/accounts/bank-deposit-reversals/:bankReversalId/reject', allowPermission('accounts.reversals.approve'),
  write.bankReversal, requireAccountLicense, controller.rejectBankDepositReversal);
accountsRouter.post('/accounts/bank-deposit-reversals/:bankReversalId/cancel', allowAnyPermission('accounts.reversals.request', 'accounts.reversals.approve'),
  write.bankReversal, requireAccountLicense, controller.cancelBankDepositReversal);
accountsRouter.get('/accounts/interest/runs', view, controller.interestRuns);
accountsRouter.get('/accounts/interest/reconciliation', view, allowPermission('accounting.view'), controller.interestReconciliation);
accountsRouter.get('/accounts/interest-postings/:postingId/voucher', view, scope.postingId, controller.interestVoucher);
accountsRouter.post('/accounts/interest-postings/:postingId/reversals', allowPermission('accounts.interest.reverse'),
  write.posting, requireAccountLicense, controller.requestInterestReversal);
accountsRouter.get('/accounts/interest-reversals/pending', allowAnyPermission('accounts.interest.approve', 'accounts.interest.reverse'),
  controller.pendingInterestReversals);
accountsRouter.post('/accounts/interest-reversals/:reversalId/approve', interestDecide, write.interestReversal, requireAccountLicense, controller.approveInterestReversal);
accountsRouter.post('/accounts/interest-reversals/:reversalId/reject', interestDecide, write.interestReversal, requireAccountLicense, controller.rejectInterestReversal);
accountsRouter.post('/accounts/interest-reversals/:reversalId/cancel', allowAnyPermission('accounts.interest.reverse', 'accounts.interest.approve'),
  write.interestReversal, requireAccountLicense, controller.cancelInterestReversal);
// 170: pagos de préstamos desde cuentas (antes de las rutas con :accountId).
accountsRouter.get('/accounts/loan-payments/context', allowPermission('accounts.loan-payments.create'), controller.loanPaymentContext);
accountsRouter.get('/accounts/loan-payments/pending', allowPermission('accounts.loan-payments.approve'), controller.pendingLoanPayments);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId', view, scope.loanPaymentId, controller.loanPaymentDetail);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId/voucher', view, scope.loanPaymentId, controller.loanPaymentVoucher);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId/reversal-voucher', view, scope.loanPaymentId, controller.loanPaymentVoucher);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/approve', allowPermission('accounts.loan-payments.approve'), write.loanPayment, requireAccountLicense, controller.approveLoanPayment);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/reject', allowPermission('accounts.loan-payments.approve'), write.loanPayment, requireAccountLicense, controller.rejectLoanPayment);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/cancel', allowPermission('accounts.loan-payments.create'), write.loanPayment, requireAccountLicense, controller.cancelLoanPayment);
accountsRouter.get('/accounts/transfer-reversals/pending',
  allowAnyPermission('accounts.reversals.approve', 'accounts.reversals.request'), controller.pendingTransferReversals);
accountsRouter.get('/accounts/transfer-reversals/:reversalId', view, scope.reversalId, controller.transferReversalDetail);
accountsRouter.get('/accounts/transfer-reversals/:reversalId/voucher', view, scope.reversalId, controller.transferReversalVoucher);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/approve', allowPermission('accounts.reversals.approve'), write.transferReversal, requireAccountLicense, controller.approveTransferReversal);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/reject', allowPermission('accounts.reversals.approve'), write.transferReversal, requireAccountLicense, controller.rejectTransferReversal);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/cancel', allowPermission('accounts.reversals.request'), write.transferReversal, requireAccountLicense, controller.cancelTransferReversal);
accountsRouter.get('/accounts/statements/:statementId', view, scope.statementId, controller.statementDetail);
accountsRouter.get('/accounts/statements/:statementId/pdf', view, scope.statementId, controller.statementPdf);
accountsRouter.get('/accounts/statements/:statementId/export', view, allowPermission('reports.view'),
  allowPermission('reports.export'), scope.statementId, controller.statementExport);
accountsRouter.get('/accounts/operations', view, controller.listOperations);
accountsRouter.get('/accounts/operations/:operationId', view, scope.operationId, controller.operationDetail);
accountsRouter.post('/accounts/operations/:operationId/approve', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), write.operation, requireAccountLicense, controller.approveOperation);
accountsRouter.post('/accounts/operations/:operationId/reject', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), write.operation, requireAccountLicense, controller.rejectOperation);
accountsRouter.post('/accounts/operations/:operationId/cancel', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), write.operation, requireAccountLicense, controller.cancelOperation);
accountsRouter.post('/accounts/operations/:operationId/execute', allowAnyPermission('accounts.deposits.execute','accounts.reversals.execute'), write.operation, requireAccountLicense, controller.executeOperation);
accountsRouter.get('/accounts/:accountId/operations/context', view, scope.accountId, controller.depositContext);
accountsRouter.get('/accounts/:accountId/operations', view, scope.accountId, controller.listOperations);
accountsRouter.post('/accounts/:accountId/operations', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), write.account, requireAccountLicense, controller.requestOperation);
accountsRouter.get('/accounts/:accountId', view, scope.accountId, controller.accountDetail);
accountsRouter.get('/accounts/:accountId/balance', view, scope.accountId, controller.accountBalance);
accountsRouter.get('/accounts/:accountId/movements', view, scope.accountId, controller.accountMovements);
accountsRouter.get('/accounts/:accountId/movements/:movementId', view, scope.accountId, controller.accountMovement);
accountsRouter.get('/accounts/:accountId/holds', view, scope.accountId, controller.accountHolds);
accountsRouter.get('/accounts/:accountId/statement', view, scope.accountId, controller.accountStatement);
accountsRouter.get('/accounts/:accountId/statements', view, scope.accountId, controller.accountStatements);
accountsRouter.post('/accounts/:accountId/statements', allowPermission('accounts.statements.issue'), write.account, requireAccountLicense, controller.issueStatement);
accountsRouter.get('/accounts/:accountId/interest', view, scope.accountId, controller.accountInterest);
accountsRouter.get('/accounts/:accountId/fees', view, scope.accountId, controller.accountFees);
accountsRouter.get('/accounts/:accountId/interest/daily', view, scope.accountId, controller.accountInterestDaily);
accountsRouter.post('/accounts/:accountId/interest/settle', allowPermission('accounts.interest.manage'), write.account, requireAccountLicense, controller.settleAccountInterest);
accountsRouter.post('/accounts/:accountId/holds', allowPermission('accounts.holds.manage'), write.account, requireAccountLicense, controller.placeHold);
accountsRouter.post('/accounts/:accountId/holds/:holdId/release', allowPermission('accounts.holds.manage'), write.account, requireAccountLicense, controller.releaseHold);
accountsRouter.get('/accounts/:accountId/deposits', view, scope.accountId, controller.accountDeposits);
accountsRouter.get('/accounts/:accountId/deposits/context', allowPermission('accounts.deposits.create'), scope.accountId, controller.depositContext);
accountsRouter.get('/accounts/:accountId/bank-deposits', view, scope.accountId, controller.accountBankDeposits);
accountsRouter.get('/accounts/:accountId/bank-deposits/context', allowPermission('accounts.deposits.create'), scope.accountId,
  controller.bankDepositContext);
accountsRouter.post('/accounts/:accountId/bank-deposits', allowPermission('accounts.deposits.create'), write.account, requireAccountLicense, controller.registerBankDeposit);
accountsRouter.post('/accounts/:accountId/deposits', allowPermission('accounts.deposits.create'), write.account, requireAccountLicense, controller.createDeposit);
accountsRouter.get('/accounts/:accountId/withdrawals', view, scope.accountId, controller.accountWithdrawals);
accountsRouter.get('/accounts/:accountId/withdrawals/context', allowPermission('accounts.withdrawals.request'), scope.accountId, controller.withdrawalContext);
accountsRouter.get('/accounts/:accountId/business-authorities', allowPermission('accounts.view'), scope.accountId, controller.businessAuthorities);
accountsRouter.post('/accounts/:accountId/withdrawals', allowPermission('accounts.withdrawals.request'), write.account, requireAccountLicense, controller.createWithdrawal);
accountsRouter.get('/accounts/:accountId/transfers', view, scope.accountId, controller.accountTransfers);
accountsRouter.get('/accounts/:accountId/transfers/context', allowPermission('accounts.transfers.create'), scope.accountId, controller.transferContext);
accountsRouter.get('/accounts/:accountId/transfers/destination', allowPermission('accounts.transfers.create'), scope.accountId, controller.transferDestination);
accountsRouter.post('/accounts/:accountId/transfers', allowPermission('accounts.transfers.create'), write.account, requireAccountLicense, controller.createTransfer);
accountsRouter.get('/accounts/:accountId/loan-payments', view, scope.accountId, controller.accountLoanPayments);
accountsRouter.post('/accounts/:accountId/loan-payments', allowPermission('accounts.loan-payments.create'), write.account, requireAccountLicense, controller.createLoanPayment);
accountsRouter.post('/accounts/:accountId/approve', allowPermission('accounts.approve'), write.account, requireAccountLicense, controller.approveAccount);
accountsRouter.post('/accounts/:accountId/reject', allowPermission('accounts.approve'), write.account, requireAccountLicense, controller.rejectAccount);
accountsRouter.post('/accounts/:accountId/suspend', allowPermission('accounts.manage'), write.account, requireAccountLicense, controller.suspendAccount);
accountsRouter.post('/accounts/:accountId/reactivate', allowPermission('accounts.manage'), write.account, requireAccountLicense, controller.reactivateAccount);
accountsRouter.post('/accounts/:accountId/restriction', allowPermission('accounts.manage'), write.account, requireAccountLicense, controller.restrictAccount);
accountsRouter.post('/accounts/:accountId/close', allowPermission('accounts.manage'), write.account, requireAccountLicense, controller.closeAccount);
// 187: cierre con saldo en un paso (liquida intereses, entrega el saldo y cierra).
accountsRouter.get('/accounts/:accountId/closing/context', allowPermission('accounts.manage'), scope.accountId, controller.closingContext);
accountsRouter.get('/accounts/:accountId/closings', view, scope.accountId, controller.accountClosings);
accountsRouter.post('/accounts/:accountId/closings', allowPermission('accounts.manage'), write.account, requireAccountLicense, controller.createClosing);
// Compatibility for consumers mounting accountsRouter alone. The customer router
// also reserves this static path before its UUID detail route.
accountsRouter.get('/clients/compliance-reviews',allowPermission('clients.compliance.view'),controller.complianceReviewQueue);
accountsRouter.get('/clients/:clientId/accounts', view, allowPermission('clients.view'), controller.clientAccounts);
accountsRouter.get('/clients/:clientId/affiliations', allowAnyPermission('accounts.view', 'clients.view'), controller.clientAffiliations);
accountsRouter.post('/clients/:clientId/affiliations', allowPermission('accounts.manage'), allowPermission('clients.view'), requireAccountLicense, controller.createAffiliation);
accountsRouter.post('/clients/:clientId/affiliations/:affiliationId/end', allowPermission('accounts.manage'), requireAccountLicense, controller.endAffiliation);
accountsRouter.get('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.view'), controller.complianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.edit'), requireAccountLicense, controller.prepareComplianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile/:profileId/review', allowPermission('clients.compliance.review'), requireAccountLicense, controller.reviewComplianceProfile);
