import type { RequestHandler } from 'express';
import * as service from './schedules.service.js';

export const getAccessSchedules: RequestHandler = (req, res, next) => service.getAccessSchedules(req, res, next);
export const postAccessSchedules: RequestHandler = (req, res, next) => service.postAccessSchedules(req, res, next);
export const patchAccessSchedulesByScheduleId: RequestHandler = (req, res, next) => service.patchAccessSchedulesByScheduleId(req, res, next);
export const postAccessSchedulesByScheduleIdDefault: RequestHandler = (req, res, next) => service.postAccessSchedulesByScheduleIdDefault(req, res, next);
export const deleteAccessSchedulesByScheduleId: RequestHandler = (req, res, next) => service.deleteAccessSchedulesByScheduleId(req, res, next);
export const postAccessSchedulesByScheduleIdActivate: RequestHandler = (req, res, next) => service.postAccessSchedulesByScheduleIdActivate(req, res, next);
export const patchTeamByMembershipIdAccessSchedule: RequestHandler = (req, res, next) => service.patchTeamByMembershipIdAccessSchedule(req, res, next);
export const patchTeamByMembershipIdScheduleBypass: RequestHandler = (req, res, next) => service.patchTeamByMembershipIdScheduleBypass(req, res, next);
export const getTeamByMembershipIdScheduleExceptions: RequestHandler = (req, res, next) => service.getTeamByMembershipIdScheduleExceptions(req, res, next);
export const postTeamByMembershipIdScheduleExceptions: RequestHandler = (req, res, next) => service.postTeamByMembershipIdScheduleExceptions(req, res, next);
export const patchTeamByMembershipIdScheduleExceptionsByExceptionId: RequestHandler = (req, res, next) => service.patchTeamByMembershipIdScheduleExceptionsByExceptionId(req, res, next);
export const deleteTeamByMembershipIdScheduleExceptionsByExceptionId: RequestHandler = (req, res, next) => service.deleteTeamByMembershipIdScheduleExceptionsByExceptionId(req, res, next);
