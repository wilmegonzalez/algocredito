import type { RequestHandler } from 'express';
import * as service from './branches.service.js';

export const getContext: RequestHandler = async (req, res, next) => {
  try {
    res.json(service.currentContext(req));
  } catch (error) {
    next(error);
  }
};

export const getBranches: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.list(req));
  } catch (error) {
    next(error);
  }
};

export const postBranch: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.create(req));
  } catch (error) {
    next(error);
  }
};

export const patchBranch: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.update(req));
  } catch (error) {
    next(error);
  }
};

export const postBranchStatus: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.changeStatus(req));
  } catch (error) {
    next(error);
  }
};

export const postBranchMain: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.makeMain(req));
  } catch (error) {
    next(error);
  }
};

export const getMemberBranches: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.getUserAssignments(req));
  } catch (error) {
    next(error);
  }
};

export const putMemberBranches: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.replaceAssignments(req));
  } catch (error) {
    next(error);
  }
};

export const postClientTransfer: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.transferClient(req));
  } catch (error) {
    next(error);
  }
};

export const getClientHistory: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.history(req, 'client'));
  } catch (error) {
    next(error);
  }
};

export const postLoanTransfer: RequestHandler = async (req, res, next) => {
  try {
    res.status(201).json(await service.transferLoan(req));
  } catch (error) {
    next(error);
  }
};

export const getLoanHistory: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.history(req, 'loan'));
  } catch (error) {
    next(error);
  }
};

export const getMetrics: RequestHandler = async (req, res, next) => {
  try {
    res.json(await service.metrics(req));
  } catch (error) {
    next(error);
  }
};
