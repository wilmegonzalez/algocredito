import type { RequestHandler } from 'express';
import * as service from './receipts.service.js';

export const getPaymentsByIdReceipt: RequestHandler = (req, res, next) => service.getPaymentsByIdReceipt(req, res, next);
export const getPaymentsByIdReceiptHtml: RequestHandler = (req, res, next) => service.getPaymentsByIdReceiptHtml(req, res, next);
export const getPaymentsByIdReceiptPdfPdf: RequestHandler = (req, res, next) => service.getPaymentsByIdReceiptPdfPdf(req, res, next);
