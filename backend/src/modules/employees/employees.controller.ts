import type { RequestHandler } from 'express';
import * as service from './employees.service.js';
import * as documents from './employee-documents.service.js';

export const getEmployees: RequestHandler = (req, res, next) =>
  service.getEmployees(req, res, next);
export const getEmployeeById: RequestHandler = (req, res, next) =>
  service.getEmployeeById(req, res, next);
export const postEmployees: RequestHandler = (req, res, next) =>
  service.postEmployees(req, res, next);
export const patchEmployee: RequestHandler = (req, res, next) =>
  service.patchEmployee(req, res, next);
export const putEmployeeSalary: RequestHandler = (req, res, next) =>
  service.putEmployeeSalary(req, res, next);
export const postEmployeeTermination: RequestHandler = (req, res, next) =>
  service.postEmployeeTermination(req, res, next);
export const postEmployeeReactivation: RequestHandler = (req, res, next) =>
  service.postEmployeeReactivation(req, res, next);
export const getEmployeeHistory: RequestHandler = (req, res, next) =>
  service.getEmployeeHistory(req, res, next);
export const postEmployeeDocuments: RequestHandler = (req, res, next) =>
  documents.postEmployeeDocuments(req, res, next);
export const getEmployeeDocuments: RequestHandler = (req, res, next) =>
  documents.getEmployeeDocuments(req, res, next);
export const getEmployeeDocumentContent: RequestHandler = (req, res, next) =>
  documents.getEmployeeDocumentContent(req, res, next);
export const postEmployeeDocumentArchive: RequestHandler = (req, res, next) =>
  documents.postEmployeeDocumentArchive(req, res, next);
