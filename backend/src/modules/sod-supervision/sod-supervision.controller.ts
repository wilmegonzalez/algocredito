import type { RequestHandler } from 'express';
import * as service from './sod-supervision.service.js';

export const getSodOperations: RequestHandler = async (req, res, next) => {
  try { res.set('Cache-Control', 'private, no-store').json(await service.listSodOperations(req)); } catch (error) { next(error); }
};

export const getSodOperationsCsv: RequestHandler = async (req, res, next) => {
  try {
    const csv = await service.exportSodOperations(req);
    res.type('text/csv; charset=utf-8')
      .setHeader('Content-Disposition', 'attachment; filename="supervision-funciones.csv"')
      .setHeader('Cache-Control', 'no-store')
      .send(csv);
  } catch (error) { next(error); }
};
