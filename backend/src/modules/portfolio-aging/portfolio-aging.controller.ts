import type { RequestHandler } from 'express';
import * as service from './portfolio-aging.service.js';

export const getBuckets: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getBuckets(req));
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

export const getLoans: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getLoans(req));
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

export const putBuckets: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.updateBuckets(req));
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
