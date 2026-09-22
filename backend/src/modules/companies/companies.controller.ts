import type { RequestHandler } from 'express';
import * as service from './companies.service.js';

export const getOrganizationSettings: RequestHandler = (req, res, next) => service.getOrganizationSettings(req, res, next);
export const patchOrganizationSettings: RequestHandler = (req, res, next) => service.patchOrganizationSettings(req, res, next);
