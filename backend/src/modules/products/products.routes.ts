import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './products.controller.js';

export const productsRouter = Router();

productsRouter.get(
  '/loan-products',
  allowPermission('loan-products.view'),
  controller.getProducts
);
productsRouter.post(
  '/loan-products',
  allowPermission('loan-products.manage'),
  controller.postProduct
);
productsRouter.patch(
  '/loan-products/:id',
  allowPermission('loan-products.manage'),
  controller.patchProduct
);
productsRouter.post(
  '/loan-products/:id/deactivate',
  allowPermission('loan-products.manage'),
  controller.postProductDeactivation
);
