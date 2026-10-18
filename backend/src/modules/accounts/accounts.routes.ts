import { Router } from 'express';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './accounts.controller.js';

/**
 * Cuentas de Clientes, fase 1: infraestructura sin operaciones monetarias.
 * No existe ninguna ruta de depósito, retiro, transferencia ni pago.
 */
export const accountsRouter = Router();
const view = allowPermission('accounts.view');
// Cuentas propias (161): solo autenticación; la titularidad la decide el vínculo confirmado.
accountsRouter.get('/me/accounts', controller.myAccounts);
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
accountsRouter.get('/accounts/:accountId', view, controller.accountDetail);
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
