import type { RequestHandler } from 'express';
import {
  assignedPortfolioOnly,
  authOf,
  uuid
} from '../../shared/http/request-helpers.js';
import {
  amortizationPdf,
  auditAmortizationExport,
  readLoanAmortization
} from './loan-amortization.service.js';
import { amortizationQuerySchema } from './loan-amortization.schemas.js';

export const getLoanAmortization: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const query = amortizationQuerySchema.parse(req.query);
    const data = await readLoanAmortization(
      auth,
      loanId,
      assignedPortfolioOnly(req),
      query
    );
    if (!data) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    res.json(data);
  } catch (error) {
    next(error);
  }
};

export const getLoanAmortizationPdf: RequestHandler = async (req, res, next) => {
  try {
    const auth = authOf(req);
    const loanId = uuid.parse(req.params.id);
    const query = amortizationQuerySchema.parse(req.query);
    const data = await readLoanAmortization(
      auth,
      loanId,
      assignedPortfolioOnly(req),
      query
    );
    if (!data) {
      res.status(404).json({ message: 'Préstamo no encontrado.' });
      return;
    }
    const pdf = amortizationPdf(data);
    await auditAmortizationExport(auth, loanId, query.view);
    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="amortizacion-${data.loan.loanNumber}.pdf"`
    );
    res.send(pdf);
  } catch (error) {
    next(error);
  }
};
