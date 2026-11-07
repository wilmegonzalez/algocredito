import express, { Router } from 'express';
import { accountReadScope, accountWriteScope } from './account-portfolio-scope.js';
import { authRateLimiter } from '../auth/auth-flow.service.js';
import { config } from '../../core/config/environment.js';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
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
const view = allowPermission('accounts.view');
const scope = {
  accountId: accountReadScope('accountId'), depositId: accountReadScope('depositId'),
  withdrawalId: accountReadScope('withdrawalId'), transferId: accountReadScope('transferId'),
  reversalId: accountReadScope('reversalId'), loanPaymentId: accountReadScope('loanPaymentId'),
  statementId: accountReadScope('statementId'), operationId: accountReadScope('operationId'),
  postingId: accountReadScope('postingId')
};
const write = {
  account: accountWriteScope('account'), withdrawal: accountWriteScope('withdrawal'), transfer: accountWriteScope('transfer'),
  transferForReversal: accountWriteScope('transferForReversal'), transferReversal: accountWriteScope('transferReversal'),
  loanPayment: accountWriteScope('loanPayment'), operation: accountWriteScope('operation'), posting: accountWriteScope('posting'),
  interestReversal: accountWriteScope('interestReversal')
};
// Cuentas propias (161): solo autenticación; la titularidad la decide el vínculo confirmado.
accountsRouter.get('/me/accounts', controller.myAccounts);
accountsRouter.get('/me/accounts/:accountId/balance', controller.myAccountBalance);
accountsRouter.get('/me/accounts/:accountId/movements', controller.myAccountMovements);
accountsRouter.get('/me/accounts/:accountId/statement', controller.myAccountStatement);
accountsRouter.get('/me/accounts/:accountId/statements', controller.myAccountStatements);
accountsRouter.post('/me/accounts/:accountId/statements', controller.issueMyStatement);
accountsRouter.get('/me/accounts/:accountId/statements/:statementId/pdf', controller.myStatementPdf);
accountsRouter.get('/accounts/enablement',view,controller.enablementOverview);
accountsRouter.post('/accounts/enablement/institution',allowPermission('organization.manage'),authRateLimiter,controller.requestInstitutionLink);
accountsRouter.post('/accounts/enablement/institution/:linkId/retract',allowPermission('organization.manage'),authRateLimiter,controller.withdrawInstitutionLink);
accountsRouter.post('/accounts/enablement/institution/:linkId/revoke',allowPermission('organization.manage'),authRateLimiter,controller.revokeInstitutionLink);
accountsRouter.post('/accounts/enablement/operator-name',allowPermission('organization.manage'),authRateLimiter,controller.updateOperatorName);
accountsRouter.post('/accounts/enablement/:productType',allowPermission('organization.manage'),authRateLimiter,controller.saveEnablement);
accountsRouter.post('/accounts/enablement-documents',allowPermission('organization.manage'),express.raw({type:['application/pdf','image/jpeg','image/png'],limit:config.MAX_UPLOAD_BYTES}),controller.uploadEnablementDocument);
accountsRouter.get('/accounts/enablement-documents/:documentId/content',view,controller.enablementDocumentContent);
accountsRouter.get('/accounts/availability', view, controller.availability);
accountsRouter.get('/accounts/terminology', allowAnyPermission('accounts.view', 'clients.view'), controller.terminology);
accountsRouter.put('/accounts/terminology', allowPermission('organization.manage'), controller.updateTerminology);
accountsRouter.get('/accounts/opening-context', allowPermission('accounts.open'), allowPermission('clients.view'), controller.openingContext);
accountsRouter.get('/accounts/products', view, controller.listProducts);
accountsRouter.get('/accounts/products/:productId', view, controller.productDetail);
accountsRouter.post('/accounts/products', allowPermission('accounts.products.manage'), controller.createProduct);
accountsRouter.post('/accounts/products/:productId/versions', allowPermission('accounts.products.manage'), controller.publishProductVersion);
accountsRouter.post('/accounts/products/:productId/status', allowPermission('accounts.products.manage'), controller.changeProductStatus);
accountsRouter.get('/accounts', view, controller.listAccounts);
accountsRouter.post('/accounts', allowPermission('accounts.open'), allowPermission('clients.view'), controller.requestAccount);
accountsRouter.get('/accounts/ledger/reconciliation', view, allowPermission('accounting.view'), controller.ledgerReconciliation);
accountsRouter.get('/accounts/deposits/:depositId', view, scope.depositId, controller.depositDetail);
accountsRouter.get('/accounts/deposits/:depositId/voucher', view, scope.depositId, controller.depositVoucher);
accountsRouter.get('/accounts/withdrawals/pending',
  allowAnyPermission('accounts.withdrawals.approve', 'accounts.withdrawals.reject'), controller.pendingWithdrawals);
accountsRouter.get('/accounts/withdrawals/:withdrawalId', view, scope.withdrawalId, controller.withdrawalDetail);
accountsRouter.get('/accounts/withdrawals/:withdrawalId/voucher', view, scope.withdrawalId, controller.withdrawalVoucher);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/approve', allowPermission('accounts.withdrawals.approve'), write.withdrawal, controller.approveWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/reject', allowPermission('accounts.withdrawals.reject'), write.withdrawal, controller.rejectWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/cancel',
  allowAnyPermission('accounts.withdrawals.request', 'accounts.withdrawals.execute'), write.withdrawal, controller.cancelWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/execute', allowPermission('accounts.withdrawals.execute'), write.withdrawal, controller.executeWithdrawal);
accountsRouter.get('/accounts/transfers/pending', allowPermission('accounts.transfers.approve'), controller.pendingTransfers);
accountsRouter.get('/accounts/transfers/:transferId', view, scope.transferId, controller.transferDetail);
accountsRouter.get('/accounts/transfers/:transferId/voucher', view, scope.transferId, controller.transferVoucher);
accountsRouter.post('/accounts/transfers/:transferId/approve', allowPermission('accounts.transfers.approve'), write.transfer, controller.approveTransfer);
accountsRouter.post('/accounts/transfers/:transferId/reject', allowPermission('accounts.transfers.approve'), write.transfer, controller.rejectTransfer);
accountsRouter.post('/accounts/transfers/:transferId/cancel', allowPermission('accounts.transfers.create'), write.transfer, controller.cancelTransfer);
accountsRouter.post('/accounts/transfers/:transferId/reversals', allowPermission('accounts.reversals.request'), write.transferForReversal, controller.requestTransferReversal);
// 171: débitos automáticos de cuotas (antes de las rutas con :accountId).
accountsRouter.get('/accounts/autodebit/settings', view, controller.autoDebitSettings);
accountsRouter.put('/accounts/autodebit/settings', allowPermission('accounts.autodebit.configure'), controller.saveAutoDebitSettings);
accountsRouter.get('/accounts/autodebit/context', allowAnyPermission('accounts.autodebit.manage', 'accounts.autodebit.approve'),
  controller.autoDebitContext);
accountsRouter.get('/accounts/autodebit/mandates', view, controller.listAutoDebitMandates);
accountsRouter.post('/accounts/autodebit/mandates', allowPermission('accounts.autodebit.manage'), controller.createAutoDebitMandate);
accountsRouter.get('/accounts/autodebit/mandates/:mandateId', view, controller.autoDebitMandateDetail);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/approve', allowPermission('accounts.autodebit.approve'), controller.approveAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/reject', allowPermission('accounts.autodebit.approve'), controller.rejectAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/suspend', allowPermission('accounts.autodebit.manage'), controller.suspendAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/reactivate',
  allowAnyPermission('accounts.autodebit.approve', 'accounts.autodebit.manage'), controller.reactivateAutoDebitMandate);
accountsRouter.post('/accounts/autodebit/mandates/:mandateId/revoke', allowPermission('accounts.autodebit.manage'), controller.revokeAutoDebitMandate);
accountsRouter.get('/accounts/autodebit/executions', view, controller.listAutoDebitExecutions);
// Excepciones de débitos automáticos: consulta y seguimiento. No cobran ni reintentan;
// la recuperación de la cuota es el cobro canónico de Pagos.
accountsRouter.get('/accounts/autodebit/exceptions', view, controller.listAutoDebitExceptions);
accountsRouter.get('/accounts/autodebit/exceptions/:executionId', view, controller.autoDebitExceptionDetail);
accountsRouter.post('/accounts/autodebit/exceptions/:executionId/notes', allowPermission('accounts.autodebit.manage'),
  controller.addAutoDebitExceptionNote);
// 172: alertas operativas de débitos automáticos. Reconocer o atender no cobra ni reintenta.
accountsRouter.get('/accounts/autodebit/alerts', view, controller.listAutoDebitAlerts);
accountsRouter.get('/accounts/autodebit/alerts/:alertId', view, controller.autoDebitAlertDetail);
accountsRouter.post('/accounts/autodebit/alerts/:alertId/acknowledge', allowPermission('accounts.autodebit.manage'),
  controller.acknowledgeAutoDebitAlert);
accountsRouter.post('/accounts/autodebit/alerts/:alertId/resolve', allowPermission('accounts.autodebit.manage'),
  controller.resolveAutoDebitAlert);
// 173: intereses de ahorro (antes de las rutas con :accountId).
const interestDecide = allowPermission('accounts.interest.approve');
accountsRouter.get('/accounts/products/:productId/interest-terms', view, controller.productInterestTerms);
accountsRouter.post('/accounts/products/:productId/interest-terms', allowPermission('accounts.interest.manage'), controller.requestInterestTerms);
accountsRouter.get('/accounts/interest-terms/pending', allowAnyPermission('accounts.interest.approve', 'accounts.interest.manage'),
  controller.pendingInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/approve', interestDecide, controller.approveInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/reject', interestDecide, controller.rejectInterestTerms);
accountsRouter.post('/accounts/interest-terms/:termsId/cancel', allowPermission('accounts.interest.manage'), controller.cancelInterestTerms);
accountsRouter.get('/accounts/interest/runs', view, controller.interestRuns);
accountsRouter.get('/accounts/interest/reconciliation', view, allowPermission('accounting.view'), controller.interestReconciliation);
accountsRouter.get('/accounts/interest-postings/:postingId/voucher', view, scope.postingId, controller.interestVoucher);
accountsRouter.post('/accounts/interest-postings/:postingId/reversals', allowPermission('accounts.interest.reverse'),
  write.posting, controller.requestInterestReversal);
accountsRouter.get('/accounts/interest-reversals/pending', allowAnyPermission('accounts.interest.approve', 'accounts.interest.reverse'),
  controller.pendingInterestReversals);
accountsRouter.post('/accounts/interest-reversals/:reversalId/approve', interestDecide, write.interestReversal, controller.approveInterestReversal);
accountsRouter.post('/accounts/interest-reversals/:reversalId/reject', interestDecide, write.interestReversal, controller.rejectInterestReversal);
accountsRouter.post('/accounts/interest-reversals/:reversalId/cancel', allowAnyPermission('accounts.interest.reverse', 'accounts.interest.approve'),
  write.interestReversal, controller.cancelInterestReversal);
// 170: pagos de préstamos desde cuentas (antes de las rutas con :accountId).
accountsRouter.get('/accounts/loan-payments/context', allowPermission('accounts.loan-payments.create'), controller.loanPaymentContext);
accountsRouter.get('/accounts/loan-payments/pending', allowPermission('accounts.loan-payments.approve'), controller.pendingLoanPayments);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId', view, scope.loanPaymentId, controller.loanPaymentDetail);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId/voucher', view, scope.loanPaymentId, controller.loanPaymentVoucher);
accountsRouter.get('/accounts/loan-payments/:loanPaymentId/reversal-voucher', view, scope.loanPaymentId, controller.loanPaymentVoucher);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/approve', allowPermission('accounts.loan-payments.approve'), write.loanPayment, controller.approveLoanPayment);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/reject', allowPermission('accounts.loan-payments.approve'), write.loanPayment, controller.rejectLoanPayment);
accountsRouter.post('/accounts/loan-payments/:loanPaymentId/cancel', allowPermission('accounts.loan-payments.create'), write.loanPayment, controller.cancelLoanPayment);
accountsRouter.get('/accounts/transfer-reversals/pending',
  allowAnyPermission('accounts.reversals.approve', 'accounts.reversals.request'), controller.pendingTransferReversals);
accountsRouter.get('/accounts/transfer-reversals/:reversalId', view, scope.reversalId, controller.transferReversalDetail);
accountsRouter.get('/accounts/transfer-reversals/:reversalId/voucher', view, scope.reversalId, controller.transferReversalVoucher);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/approve', allowPermission('accounts.reversals.approve'), write.transferReversal, controller.approveTransferReversal);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/reject', allowPermission('accounts.reversals.approve'), write.transferReversal, controller.rejectTransferReversal);
accountsRouter.post('/accounts/transfer-reversals/:reversalId/cancel', allowPermission('accounts.reversals.request'), write.transferReversal, controller.cancelTransferReversal);
accountsRouter.get('/accounts/statements/:statementId', view, scope.statementId, controller.statementDetail);
accountsRouter.get('/accounts/statements/:statementId/pdf', view, scope.statementId, controller.statementPdf);
accountsRouter.get('/accounts/operations', view, controller.listOperations);
accountsRouter.get('/accounts/operations/:operationId', view, scope.operationId, controller.operationDetail);
accountsRouter.post('/accounts/operations/:operationId/approve', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), write.operation, controller.approveOperation);
accountsRouter.post('/accounts/operations/:operationId/reject', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), write.operation, controller.rejectOperation);
accountsRouter.post('/accounts/operations/:operationId/cancel', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), write.operation, controller.cancelOperation);
accountsRouter.post('/accounts/operations/:operationId/execute', allowAnyPermission('accounts.deposits.execute','accounts.reversals.execute'), write.operation, controller.executeOperation);
accountsRouter.get('/accounts/:accountId/operations/context', view, scope.accountId, controller.depositContext);
accountsRouter.get('/accounts/:accountId/operations', view, scope.accountId, controller.listOperations);
accountsRouter.post('/accounts/:accountId/operations', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), write.account, controller.requestOperation);
accountsRouter.get('/accounts/:accountId', view, scope.accountId, controller.accountDetail);
accountsRouter.get('/accounts/:accountId/balance', view, scope.accountId, controller.accountBalance);
accountsRouter.get('/accounts/:accountId/movements', view, scope.accountId, controller.accountMovements);
accountsRouter.get('/accounts/:accountId/movements/:movementId', view, scope.accountId, controller.accountMovement);
accountsRouter.get('/accounts/:accountId/holds', view, scope.accountId, controller.accountHolds);
accountsRouter.get('/accounts/:accountId/statement', view, scope.accountId, controller.accountStatement);
accountsRouter.get('/accounts/:accountId/statements', view, scope.accountId, controller.accountStatements);
accountsRouter.post('/accounts/:accountId/statements', allowPermission('accounts.statements.issue'), write.account, controller.issueStatement);
accountsRouter.get('/accounts/:accountId/interest', view, scope.accountId, controller.accountInterest);
accountsRouter.get('/accounts/:accountId/interest/daily', view, scope.accountId, controller.accountInterestDaily);
accountsRouter.post('/accounts/:accountId/interest/settle', allowPermission('accounts.interest.manage'), write.account, controller.settleAccountInterest);
accountsRouter.post('/accounts/:accountId/holds', allowPermission('accounts.holds.manage'), write.account, controller.placeHold);
accountsRouter.post('/accounts/:accountId/holds/:holdId/release', allowPermission('accounts.holds.manage'), write.account, controller.releaseHold);
accountsRouter.get('/accounts/:accountId/deposits', view, scope.accountId, controller.accountDeposits);
accountsRouter.get('/accounts/:accountId/deposits/context', allowPermission('accounts.deposits.create'), scope.accountId, controller.depositContext);
accountsRouter.post('/accounts/:accountId/deposits', allowPermission('accounts.deposits.create'), write.account, controller.createDeposit);
accountsRouter.get('/accounts/:accountId/withdrawals', view, scope.accountId, controller.accountWithdrawals);
accountsRouter.get('/accounts/:accountId/withdrawals/context', allowPermission('accounts.withdrawals.request'), scope.accountId, controller.withdrawalContext);
accountsRouter.post('/accounts/:accountId/withdrawals', allowPermission('accounts.withdrawals.request'), write.account, controller.createWithdrawal);
accountsRouter.get('/accounts/:accountId/transfers', view, scope.accountId, controller.accountTransfers);
accountsRouter.get('/accounts/:accountId/transfers/context', allowPermission('accounts.transfers.create'), scope.accountId, controller.transferContext);
accountsRouter.get('/accounts/:accountId/transfers/destination', allowPermission('accounts.transfers.create'), scope.accountId, controller.transferDestination);
accountsRouter.post('/accounts/:accountId/transfers', allowPermission('accounts.transfers.create'), write.account, controller.createTransfer);
accountsRouter.get('/accounts/:accountId/loan-payments', view, scope.accountId, controller.accountLoanPayments);
accountsRouter.post('/accounts/:accountId/loan-payments', allowPermission('accounts.loan-payments.create'), write.account, controller.createLoanPayment);
accountsRouter.post('/accounts/:accountId/approve', allowPermission('accounts.approve'), write.account, controller.approveAccount);
accountsRouter.post('/accounts/:accountId/reject', allowPermission('accounts.approve'), write.account, controller.rejectAccount);
accountsRouter.post('/accounts/:accountId/suspend', allowPermission('accounts.manage'), write.account, controller.suspendAccount);
accountsRouter.post('/accounts/:accountId/reactivate', allowPermission('accounts.manage'), write.account, controller.reactivateAccount);
accountsRouter.post('/accounts/:accountId/restriction', allowPermission('accounts.manage'), write.account, controller.restrictAccount);
accountsRouter.post('/accounts/:accountId/close', allowPermission('accounts.manage'), write.account, controller.closeAccount);
// Compatibility for consumers mounting accountsRouter alone. The customer router
// also reserves this static path before its UUID detail route.
accountsRouter.get('/clients/compliance-reviews',allowPermission('clients.compliance.view'),controller.complianceReviewQueue);
accountsRouter.get('/clients/:clientId/accounts', view, allowPermission('clients.view'), controller.clientAccounts);
accountsRouter.get('/clients/:clientId/affiliations', allowAnyPermission('accounts.view', 'clients.view'), controller.clientAffiliations);
accountsRouter.post('/clients/:clientId/affiliations', allowPermission('accounts.manage'), allowPermission('clients.view'), controller.createAffiliation);
accountsRouter.post('/clients/:clientId/affiliations/:affiliationId/end', allowPermission('accounts.manage'), controller.endAffiliation);
accountsRouter.get('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.view'), controller.complianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.edit'), controller.prepareComplianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile/:profileId/review', allowPermission('clients.compliance.review'), controller.reviewComplianceProfile);
