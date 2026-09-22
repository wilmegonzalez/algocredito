import type { RequestHandler } from 'express';
import * as service from './subscriptions.service.js';

export const getSubscription: RequestHandler = (req, res, next) => service.getSubscription(req, res, next);
export const getStoreProducts: RequestHandler = (req, res, next) => service.getStoreProducts(req, res, next);
export const createPurchaseIntent: RequestHandler = (req, res, next) => service.createPurchaseIntent(req, res, next);
export const verifyStorePurchase: RequestHandler = (req, res, next) => service.verifyStorePurchase(req, res, next);
export const getManagementLink: RequestHandler = (req, res, next) => service.getManagementLink(req, res, next);
