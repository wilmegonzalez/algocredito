import { Router } from 'express';
import { allowPermission, requireBusinessWeb } from '../../core/security/auth.middleware.js';
import * as controller from './business-savings.controller.js';

export const businessSavingsRouter = Router();
const view = [allowPermission('accounts.view'), allowPermission('clients.view'), allowPermission('clients.compliance.view')];
const prepare = [...view, allowPermission('accounts.open'), allowPermission('clients.company.manage'), requireBusinessWeb];
const review = [...view, allowPermission('accounts.approve'), allowPermission('clients.company.review'), requireBusinessWeb];
const root = '/clients/:id/business-savings';
const products = '/accounts/business-savings/products';
businessSavingsRouter.get(products, allowPermission('accounts.view'), controller.listProducts);
businessSavingsRouter.put(products + '/:id', allowPermission('accounts.view'), allowPermission('accounts.products.manage'), requireBusinessWeb, controller.updateProduct);
businessSavingsRouter.get(root, ...view, controller.readDossier);
businessSavingsRouter.post(root + '/instruments', ...prepare, controller.createInstrument);
businessSavingsRouter.post(root + '/instruments/:instrumentId/signatures', ...prepare, controller.captureSignature);
businessSavingsRouter.post(root + '/instruments/:instrumentId/review', ...review, controller.reviewInstrument);
