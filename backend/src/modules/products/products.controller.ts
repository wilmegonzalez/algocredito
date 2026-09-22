import type { RequestHandler } from 'express';
import * as service from './products.service.js';

export const getProducts: RequestHandler = (req, res, next) =>
  service.getProducts(req, res, next);
export const postProduct: RequestHandler = (req, res, next) =>
  service.postProduct(req, res, next);
export const patchProduct: RequestHandler = (req, res, next) =>
  service.patchProduct(req, res, next);
export const postProductDeactivation: RequestHandler = (req, res, next) =>
  service.postProductDeactivation(req, res, next);
