import type { RequestHandler } from 'express';
import * as service from './geolocation.service.js';

export const getSettings: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getSettings(req));
  } catch (error) {
    next(error);
  }
};

export const putSettings: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.updateSettings(req));
  } catch (error) {
    next(error);
  }
};

export const getRecords: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.list(req));
  } catch (error) {
    next(error);
  }
};

export const postRecord: RequestHandler = async (req, res, next) => {
  try {
    const result = await service.capture(req);
    res.status(result.replayed ? 200 : 201).json(result);
  } catch (error) {
    next(error);
  }
};

export const postCorrection: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.correct(req));
  } catch (error) {
    next(error);
  }
};

export const postVerification: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.verify(req));
  } catch (error) {
    next(error);
  }
};

