import type { RequestHandler } from 'express';
import * as service from './portfolio-rates.service.js';

export const getOptions: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getOptions(req));
  } catch (error) {
    next(error);
  }
};

export const getSummary: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getSummary(req));
  } catch (error) {
    next(error);
  }
};

export const getHistory: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getHistory(req));
  } catch (error) {
    next(error);
  }
};

export const postSnapshot: RequestHandler = async (req, res, next) => {
  try {
    const result = await service.createSnapshot(req);
    res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    next(error);
  }
};
