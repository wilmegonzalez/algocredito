import type { RequestHandler } from 'express';
import * as service from './exports.service.js';

export const getCatalog: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.catalog(req));
  } catch (error) {
    next(error);
  }
};

export const getExport: RequestHandler = async (req, res, next) => {
  try {
    await service.download(req, res);
  } catch (error) {
    next(error);
  }
};
