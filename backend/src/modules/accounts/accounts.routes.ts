import { Router } from 'express';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './accounts.controller.js';

/**
 * Cuentas de Clientes: infraestructura (160), seguridad (161), subledger con
 * consultas de saldo, historial y retenciones (162), depósitos (163) y retiros
 * en efectivo (164) integrados con Caja y Contabilidad y estados de cuenta (168,
 * solo documentos). No existe ninguna ruta de transferencia, intereses ni pago
 * de préstamos desde cuentas.
 */
export const accountsRouter = Router();
const view = allowPermission('accounts.view');
// Cuentas propias (161): solo autenticación; la titularidad la decide el vínculo confirmado.
accountsRouter.get('/me/accounts', controller.myAccounts);
accountsRouter.get('/me/accounts/:accountId/balance', controller.myAccountBalance);
accountsRouter.get('/me/accounts/:accountId/movements', controller.myAccountMovements);
accountsRouter.get('/me/accounts/:accountId/statement', controller.myAccountStatement);
accountsRouter.get('/me/accounts/:accountId/statements', controller.myAccountStatements);
accountsRouter.post('/me/accounts/:accountId/statements', controller.issueMyStatement);
accountsRouter.get('/me/accounts/:accountId/statements/:statementId/pdf', controller.myStatementPdf);
accountsRouter.get('/accounts/availability', view, controller.availability);
accountsRouter.get('/accounts/terminology', allowAnyPermission('accounts.view', 'clients.view'), controller.terminology);
accountsRouter.put('/accounts/terminology', allowPermission('organization.manage'), controller.updateTerminology);
accountsRouter.get('/accounts/products', view, controller.listProducts);
accountsRouter.get('/accounts/products/:productId', view, controller.productDetail);
accountsRouter.post('/accounts/products', allowPermission('accounts.products.manage'), controller.createProduct);
accountsRouter.post('/accounts/products/:productId/versions', allowPermission('accounts.products.manage'), controller.publishProductVersion);
accountsRouter.post('/accounts/products/:productId/status', allowPermission('accounts.products.manage'), controller.changeProductStatus);
accountsRouter.get('/accounts', view, controller.listAccounts);
accountsRouter.post('/accounts', allowPermission('accounts.open'), allowPermission('clients.view'), controller.requestAccount);
accountsRouter.get('/accounts/ledger/reconciliation', view, allowPermission('accounting.view'), controller.ledgerReconciliation);
accountsRouter.get('/accounts/deposits/:depositId', view, controller.depositDetail);
accountsRouter.get('/accounts/deposits/:depositId/voucher', view, controller.depositVoucher);
accountsRouter.get('/accounts/withdrawals/pending',
  allowAnyPermission('accounts.withdrawals.approve', 'accounts.withdrawals.reject'), controller.pendingWithdrawals);
accountsRouter.get('/accounts/withdrawals/:withdrawalId', view, controller.withdrawalDetail);
accountsRouter.get('/accounts/withdrawals/:withdrawalId/voucher', view, controller.withdrawalVoucher);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/approve', allowPermission('accounts.withdrawals.approve'), controller.approveWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/reject', allowPermission('accounts.withdrawals.reject'), controller.rejectWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/cancel',
  allowAnyPermission('accounts.withdrawals.request', 'accounts.withdrawals.execute'), controller.cancelWithdrawal);
accountsRouter.post('/accounts/withdrawals/:withdrawalId/execute', allowPermission('accounts.withdrawals.execute'), controller.executeWithdrawal);
accountsRouter.get('/accounts/statements/:statementId', view, controller.statementDetail);
accountsRouter.get('/accounts/statements/:statementId/pdf', view, controller.statementPdf);
accountsRouter.get('/accounts/operations', view, controller.listOperations);
accountsRouter.get('/accounts/operations/:operationId', view, controller.operationDetail);
accountsRouter.post('/accounts/operations/:operationId/approve', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), controller.approveOperation);
accountsRouter.post('/accounts/operations/:operationId/reject', allowAnyPermission('accounts.deposits.approve','accounts.reversals.approve'), controller.rejectOperation);
accountsRouter.post('/accounts/operations/:operationId/cancel', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), controller.cancelOperation);
accountsRouter.post('/accounts/operations/:operationId/execute', allowAnyPermission('accounts.deposits.execute','accounts.reversals.execute'), controller.executeOperation);
accountsRouter.get('/accounts/:accountId/operations/context', view, controller.depositContext);
accountsRouter.get('/accounts/:accountId/operations', view, controller.listOperations);
accountsRouter.post('/accounts/:accountId/operations', allowAnyPermission('accounts.deposits.create','accounts.reversals.request'), controller.requestOperation);
accountsRouter.get('/accounts/:accountId', view, controller.accountDetail);
accountsRouter.get('/accounts/:accountId/balance', view, controller.accountBalance);
accountsRouter.get('/accounts/:accountId/movements', view, controller.accountMovements);
accountsRouter.get('/accounts/:accountId/movements/:movementId', view, controller.accountMovement);
accountsRouter.get('/accounts/:accountId/holds', view, controller.accountHolds);
accountsRouter.get('/accounts/:accountId/statement', view, controller.accountStatement);
accountsRouter.get('/accounts/:accountId/statements', view, controller.accountStatements);
accountsRouter.post('/accounts/:accountId/statements', allowPermission('accounts.statements.issue'), controller.issueStatement);
accountsRouter.post('/accounts/:accountId/holds', allowPermission('accounts.holds.manage'), controller.placeHold);
accountsRouter.post('/accounts/:accountId/holds/:holdId/release', allowPermission('accounts.holds.manage'), controller.releaseHold);
accountsRouter.get('/accounts/:accountId/deposits', view, controller.accountDeposits);
accountsRouter.get('/accounts/:accountId/deposits/context', allowPermission('accounts.deposits.create'), controller.depositContext);
accountsRouter.post('/accounts/:accountId/deposits', allowPermission('accounts.deposits.create'), controller.createDeposit);
accountsRouter.get('/accounts/:accountId/withdrawals', view, controller.accountWithdrawals);
accountsRouter.get('/accounts/:accountId/withdrawals/context', allowPermission('accounts.withdrawals.request'), controller.withdrawalContext);
accountsRouter.post('/accounts/:accountId/withdrawals', allowPermission('accounts.withdrawals.request'), controller.createWithdrawal);
accountsRouter.post('/accounts/:accountId/approve', allowPermission('accounts.approve'), controller.approveAccount);
accountsRouter.post('/accounts/:accountId/reject', allowPermission('accounts.approve'), controller.rejectAccount);
accountsRouter.post('/accounts/:accountId/suspend', allowPermission('accounts.manage'), controller.suspendAccount);
accountsRouter.post('/accounts/:accountId/reactivate', allowPermission('accounts.manage'), controller.reactivateAccount);
accountsRouter.post('/accounts/:accountId/restriction', allowPermission('accounts.manage'), controller.restrictAccount);
accountsRouter.post('/accounts/:accountId/close', allowPermission('accounts.manage'), controller.closeAccount);
accountsRouter.get('/clients/:clientId/accounts', view, allowPermission('clients.view'), controller.clientAccounts);
accountsRouter.get('/clients/:clientId/affiliations', allowAnyPermission('accounts.view', 'clients.view'), controller.clientAffiliations);
accountsRouter.post('/clients/:clientId/affiliations', allowPermission('accounts.manage'), allowPermission('clients.view'), controller.createAffiliation);
accountsRouter.post('/clients/:clientId/affiliations/:affiliationId/end', allowPermission('accounts.manage'), controller.endAffiliation);
accountsRouter.get('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.view'), controller.complianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile', allowPermission('clients.compliance.edit'), controller.prepareComplianceProfile);
accountsRouter.post('/clients/:clientId/compliance-profile/:profileId/review', allowPermission('clients.compliance.review'), controller.reviewComplianceProfile);
