import type { RequestHandler } from 'express';
import * as service from './reconciliation.service.js';

export const postDetection: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.detect(req));
  } catch (error) {
    next(error);
  }
};

export const getFindings: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listFindings(req));
  } catch (error) {
    next(error);
  }
};

export const postFindingReview: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.reviewFinding(req));
  } catch (error) {
    next(error);
  }
};

export const getOperationalDay: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.dayStatus(req));
  } catch (error) {
    next(error);
  }
};

export const postOperationalDayClose: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.closeDay(req));
  } catch (error) {
    next(error);
  }
};

export const postOperationalDayReopen: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.reopenDay(req));
  } catch (error) {
    next(error);
  }
};

export const getOperationalDayHistory: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.dayHistory(req));
  } catch (error) {
    next(error);
  }
};

export const getFinding: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getFinding(req));
  } catch (error) {
    next(error);
  }
};

export const postFindingNote: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.addFindingNote(req));
  } catch (error) {
    next(error);
  }
};

export const getDuplicatePayments: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listDuplicatePayments(req));
  } catch (error) {
    next(error);
  }
};
