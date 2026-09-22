import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './receipts.controller.js';

export const receiptsRouter = Router();

receiptsRouter.get('/payments/:id/receipt', allowPermission('payments.view'), controller.getPaymentsByIdReceipt);
// Misma definición del recibo que el PDF, servida como HTML para la vista
// previa y la impresión.
receiptsRouter.get('/payments/:id/receipt.html', allowPermission('payments.view'), controller.getPaymentsByIdReceiptHtml);
receiptsRouter.get('/payments/:id/receipt.pdf', allowPermission('payments.view'), controller.getPaymentsByIdReceiptPdfPdf);
