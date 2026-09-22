import type { RequestHandler } from 'express';
import * as service from './payroll.service.js';

export const getPayrollPeriods: RequestHandler = (req, res, next) =>
  service.getPayrollPeriods(req, res, next);
export const getPayrollPeriodById: RequestHandler = (req, res, next) =>
  service.getPayrollPeriodById(req, res, next);
export const postPayrollPeriods: RequestHandler = (req, res, next) =>
  service.postPayrollPeriods(req, res, next);
export const postPayrollCalculation: RequestHandler = (req, res, next) =>
  service.postPayrollCalculation(req, res, next);
export const postPayrollReview: RequestHandler = (req, res, next) =>
  service.postPayrollReview(req, res, next);
export const postPayrollApproval: RequestHandler = (req, res, next) =>
  service.postPayrollApproval(req, res, next);
export const postPayrollClosure: RequestHandler = (req, res, next) =>
  service.postPayrollClosure(req, res, next);
export const postPayrollCancellation: RequestHandler = (req, res, next) =>
  service.postPayrollCancellation(req, res, next);
export const getPayslip: RequestHandler = (req, res, next) =>
  service.getPayslip(req, res, next);
export const getPayrollConcepts: RequestHandler = (req, res, next) =>
  service.getPayrollConcepts(req, res, next);
export const postPayrollConcepts: RequestHandler = (req, res, next) =>
  service.postPayrollConcepts(req, res, next);

export const postPayrollPreset: RequestHandler = (req, res, next) =>
  service.postPayrollPreset(req, res, next);
export const patchPayrollConcept: RequestHandler = (req, res, next) =>
  service.patchPayrollConcept(req, res, next);
export const postEmployeeAdvances: RequestHandler = (req, res, next) =>
  service.postEmployeeAdvances(req, res, next);
export const getEmployeeAdvances: RequestHandler = (req, res, next) =>
  service.getEmployeeAdvances(req, res, next);
export const getPayrollPeriodExport: RequestHandler = (req, res, next) =>
  service.getPayrollPeriodExport(req, res, next);
