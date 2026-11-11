import type { RequestHandler } from 'express';
import * as service from './users.service.js';

export const getMe: RequestHandler = (req, res, next) => service.getMe(req, res, next);
export const getTeam: RequestHandler = (req, res, next) => service.getTeam(req, res, next);
export const getTeamMemberProfile: RequestHandler = (req, res, next) => service.getTeamMemberProfile(req, res, next);
export const getTeamMemberAccessMatrix: RequestHandler = (req, res, next) => service.getTeamMemberAccessMatrix(req, res, next);
export const postTeam: RequestHandler = (req, res, next) => service.postTeam(req, res, next);
export const patchTeamByMembershipId: RequestHandler = (req, res, next) => service.patchTeamByMembershipId(req, res, next);
export const patchOperationalFunction: RequestHandler = (req, res, next) => service.changeOperationalFunction(req, res, next);
export const postTeamByMembershipIdResetPassword: RequestHandler = (req, res, next) => service.postTeamByMembershipIdResetPassword(req, res, next);
export const postTeamTransferOwnership: RequestHandler = (req, res, next) => service.postTeamTransferOwnership(req, res, next);

export const putMemberRole: RequestHandler = (req, res, next) => service.putMemberRole(req, res, next);
export const deleteMemberRole: RequestHandler = (req, res, next) => service.deleteMemberRole(req, res, next);
