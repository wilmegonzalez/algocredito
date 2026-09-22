import type { RequestHandler } from 'express';
import * as service from './portfolio-management.service.js';

export const postPreview: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.preview(req));
  } catch (error) {
    next(error);
  }
};

export const postExport: RequestHandler = async (req, res, next) => {
  try {
    const csv = await service.exportCsv(req);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="cartera-segmentada.csv"'
    );
    res.send(`\uFEFF${csv}`);
  } catch (error) {
    next(error);
  }
};

export const getOptions: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.options(req));
  } catch (error) {
    next(error);
  }
};

export const getSegments: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listSegments(req));
  } catch (error) {
    next(error);
  }
};

export const postSegment: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.createSegment(req));
  } catch (error) {
    next(error);
  }
};

export const putSegment: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.updateSegment(req));
  } catch (error) {
    next(error);
  }
};

export const getTargets: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.listTargets(req));
  } catch (error) {
    next(error);
  }
};

export const postTarget: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.createTarget(req));
  } catch (error) {
    next(error);
  }
};

export const putTarget: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.updateTarget(req));
  } catch (error) {
    next(error);
  }
};

export const postAssignmentJob: RequestHandler = async (req, res, next) => {
  try {
    const job = await service.createJob(req);
    res.status(job.reused ? 200 : 202).json(job);
  } catch (error) {
    next(error);
  }
};

export const getAssignmentJob: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getJob(req));
  } catch (error) {
    next(error);
  }
};

export const getAssignmentHistory: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getHistory(req));
  } catch (error) {
    next(error);
  }
};
