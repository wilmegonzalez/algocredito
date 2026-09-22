import type { RequestHandler } from 'express';
import * as service from './auth.service.js';

export const postRegister: RequestHandler = (req, res, next) => service.postRegister(req, res, next);
export const postBootstrap: RequestHandler = (req, res, next) => service.postBootstrap(req, res, next);
export const postLogin: RequestHandler = (req, res, next) => service.postLogin(req, res, next);
export const postSelectOrganization: RequestHandler = (req, res, next) => service.postSelectOrganization(req, res, next);
export const postRefresh: RequestHandler = (req, res, next) => service.postRefresh(req, res, next);
export const getOrganizations: RequestHandler = (req, res, next) => service.getOrganizations(req, res, next);
export const getSession: RequestHandler = (req, res, next) => service.getSession(req, res, next);
export const postSwitchOrganization: RequestHandler = (req, res, next) => service.postSwitchOrganization(req, res, next);
export const postLogout: RequestHandler = (req, res, next) => service.postLogout(req, res, next);
