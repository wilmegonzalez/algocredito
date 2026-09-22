import type { RequestHandler } from 'express';
import * as service from './collection-goals.service.js';

export const getOptions: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.options(req));
  } catch (error) {
    next(error);
  }
};

export const getGoals: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.list(req));
  } catch (error) {
    next(error);
  }
};

export const getProgress: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getProgress(req));
  } catch (error) {
    next(error);
  }
};

export const getDetails: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.details(req));
  } catch (error) {
    next(error);
  }
};

export const postRefresh: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.refresh(req));
  } catch (error) {
    next(error);
  }
};

export const putPaymentAttribution: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.regularizeAttribution(req));
  } catch (error) {
    next(error);
  }
};

export const postGoal: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.create(req));
  } catch (error) {
    next(error);
  }
};

export const putGoal: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.update(req));
  } catch (error) {
    next(error);
  }
};

export const postActivate: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.activate(req));
  } catch (error) {
    next(error);
  }
};

export const postClose: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.close(req));
  } catch (error) {
    next(error);
  }
};

export const postCancel: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.cancel(req));
  } catch (error) {
    next(error);
  }
};
