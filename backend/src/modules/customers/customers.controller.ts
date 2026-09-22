import type { RequestHandler } from 'express';
import * as service from './customers.service.js';
import * as lifecycle from './client-lifecycle.service.js';

export const getClients: RequestHandler = (req, res, next) => service.getClients(req, res, next);
export const getClientById: RequestHandler = (req, res, next) =>
  service.getClientById(req, res, next);
export const postClients: RequestHandler = (req, res, next) => service.postClients(req, res, next);
export const patchClientsById: RequestHandler = (req, res, next) => service.patchClientsById(req, res, next);
export const postClientsByIdReview: RequestHandler = (req, res, next) => service.postClientsByIdReview(req, res, next);
export const postClientsByIdReopen: RequestHandler = (req, res, next) =>
  service.postClientsByIdReopen(req, res, next);
export const getClientsByIdApprovalHistory: RequestHandler = (req, res, next) =>
  service.getClientsByIdApprovalHistory(req, res, next);
export const getClientAssignees: RequestHandler = (req, res, next) => service.getClientAssignees(req, res, next);
export const patchClientsByIdAssignment: RequestHandler = (req, res, next) => service.patchClientsByIdAssignment(req, res, next);
export const getClientLifecycle: RequestHandler = (req, res, next) =>
  lifecycle.getClientLifecycle(req, res, next);
export const postClientArchive: RequestHandler = (req, res, next) =>
  lifecycle.postClientArchive(req, res, next);
export const postClientRestore: RequestHandler = (req, res, next) =>
  lifecycle.postClientRestore(req, res, next);
export const postClientAnonymize: RequestHandler = (req, res, next) =>
  lifecycle.postClientAnonymize(req, res, next);
export const postClientPurge: RequestHandler = (req, res, next) =>
  lifecycle.postClientPurge(req, res, next);
export const getClientDocumentAvailability: RequestHandler = (req, res, next) =>
  service.getClientDocumentAvailability(req, res, next);
