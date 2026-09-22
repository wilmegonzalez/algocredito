import type { RequestHandler } from 'express';
import {
  createReceiptPdf
} from '../../modules/receipts/receipt-pdf.service.js';
import {
  renderReceiptHtml
} from '../../modules/receipts/receipt-html.renderer.js';
import {
  receiptForAuthorizedPayment,
  uuid
} from '../../shared/http/request-helpers.js';

export const getPaymentsByIdReceipt: RequestHandler = async (req, res, next) => {
  try {
    const paymentId = uuid.parse(req.params.id);
    const receipt = await receiptForAuthorizedPayment(req, paymentId);
    if (!receipt) {
      res.status(404).json({
        code: 'RECEIPT_NOT_FOUND',
        message: 'Recibo no encontrado o fuera de tu cartera autorizada.'
      });
      return;
    }
    res.json(receipt);
  } catch (error) {
    next(error);
  }
};

/**
 * Recibo listo para ver e imprimir.
 *
 * Devuelve el mismo documento que el PDF, renderizado en HTML. Angular lo
 * muestra tal cual en la vista previa y lo manda a la impresora sin
 * componer nada por su cuenta, que es lo que antes hacía divergir la
 * impresión del PDF.
 */
export const getPaymentsByIdReceiptHtml: RequestHandler = async (req, res, next) => {
  try {
    const paymentId = uuid.parse(req.params.id);
    const receipt = await receiptForAuthorizedPayment(req, paymentId);
    if (!receipt) {
      res.status(404).json({
        code: 'RECEIPT_NOT_FOUND',
        message: 'Recibo no encontrado o fuera de tu cartera autorizada.'
      });
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    // El documento se abre en una ventana propia y no carga nada de
    // terceros salvo el logotipo de la empresa, que además se valida.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'"
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(renderReceiptHtml(receipt));
  } catch (error) {
    next(error);
  }
};

export const getPaymentsByIdReceiptPdfPdf: RequestHandler = async (req, res, next) => {
  try {
    const paymentId = uuid.parse(req.params.id);
    const receipt = await receiptForAuthorizedPayment(req, paymentId);
    if (!receipt) {
      res.status(404).json({
        code: 'RECEIPT_NOT_FOUND',
        message: 'Recibo no encontrado o fuera de tu cartera autorizada.'
      });
      return;
    }
    const pdf = createReceiptPdf(receipt);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${receipt.receiptNumber}.pdf"`
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  } catch (error) {
    next(error);
  }
};
