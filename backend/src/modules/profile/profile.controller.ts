import type { RequestHandler } from 'express';
import * as service from './profile.service.js';

export const getProfile: RequestHandler = (req, res, next) => service.getProfile(req, res, next);
export const patchProfileSessionPreference: RequestHandler = (req, res, next) => service.patchProfileSessionPreference(req, res, next);
export const postChangePassword: RequestHandler = (req, res, next) => service.postChangePassword(req, res, next);
