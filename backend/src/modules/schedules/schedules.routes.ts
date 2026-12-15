import { Router } from 'express';
import { allowAnyPermission, allowPermission, allowTenantOwner } from '../../core/security/auth.middleware.js';
import * as controller from './schedules.controller.js';

export const schedulesRouter = Router();

schedulesRouter.get('/access-schedules', allowAnyPermission('team.view', 'team.manage'), controller.getAccessSchedules);
schedulesRouter.post('/access-schedules', allowPermission('team.manage'), controller.postAccessSchedules);
schedulesRouter.patch('/access-schedules/:scheduleId', allowPermission('team.manage'), controller.patchAccessSchedulesByScheduleId);
schedulesRouter.post('/access-schedules/:scheduleId/default', allowPermission('team.manage'), controller.postAccessSchedulesByScheduleIdDefault);
schedulesRouter.delete('/access-schedules/:scheduleId', allowPermission('team.manage'), controller.deleteAccessSchedulesByScheduleId);
schedulesRouter.post('/access-schedules/:scheduleId/activate', allowPermission('team.manage'), controller.postAccessSchedulesByScheduleIdActivate);
schedulesRouter.patch('/users/:membershipId/access-schedule', allowPermission('team.manage'), controller.patchTeamByMembershipIdAccessSchedule);
schedulesRouter.patch('/users/:membershipId/schedule-bypass', allowTenantOwner, controller.patchTeamByMembershipIdScheduleBypass);
schedulesRouter.get('/users/:membershipId/schedule-exceptions', allowPermission('team.manage'), controller.getTeamByMembershipIdScheduleExceptions);
schedulesRouter.post('/users/:membershipId/schedule-exceptions', allowPermission('team.manage'), controller.postTeamByMembershipIdScheduleExceptions);
schedulesRouter.patch('/users/:membershipId/schedule-exceptions/:exceptionId', allowPermission('team.manage'), controller.patchTeamByMembershipIdScheduleExceptionsByExceptionId);
schedulesRouter.delete('/users/:membershipId/schedule-exceptions/:exceptionId', allowPermission('team.manage'), controller.deleteTeamByMembershipIdScheduleExceptionsByExceptionId);
