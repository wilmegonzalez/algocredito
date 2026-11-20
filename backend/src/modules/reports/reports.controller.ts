import type { RequestHandler } from 'express';
import * as service from './reports.service.js';
export const getReportClients: RequestHandler = (req, res, next) => service.getReportClients(req, res, next);

export const getReports: RequestHandler = (req, res, next) =>
  service.getReports(req, res, next);
export const getReportExport: RequestHandler = (req, res, next) =>
  service.getReportExport(req, res, next);
export const getReportCatalog: RequestHandler = (req, res, next) =>
  service.getReportCatalog(req, res, next);
export const getDetailedReport: RequestHandler = (req, res, next) =>
  service.getDetailedReport(req, res, next);
export const exportDetailedReport: RequestHandler = (req, res, next) =>
  service.exportDetailedReport(req, res, next);
