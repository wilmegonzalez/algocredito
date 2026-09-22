import type { RequestHandler } from 'express';
import * as service from './documents.service.js';

export const getClientDocuments: RequestHandler = (req, res, next) =>
  service.getClientDocuments(req, res, next);
export const putClientDocument: RequestHandler = (req, res, next) =>
  service.putClientDocument(req, res, next);
export const getClientDocumentContent: RequestHandler = (req, res, next) =>
  service.getClientDocumentContent(req, res, next);
