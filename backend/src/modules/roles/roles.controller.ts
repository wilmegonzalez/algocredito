import type { RequestHandler } from 'express';
import * as service from './roles.service.js';

export const getRoles: RequestHandler = (req, res, next) => service.getRoles(req, res, next);
export const postRoles: RequestHandler = (req, res, next) => service.postRoles(req, res, next);
export const patchRolesByRoleId: RequestHandler = (req, res, next) => service.patchRolesByRoleId(req, res, next);
export const deleteRolesByRoleId: RequestHandler = (req, res, next) => service.deleteRolesByRoleId(req, res, next);
