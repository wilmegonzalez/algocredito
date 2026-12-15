import { Router } from 'express';
import { allowAnyPermission, allowPermission, allowTenantOwner } from '../../core/security/auth.middleware.js';
import { changeRoleAssignments } from './role-assignments.service.js';

import * as controller from './users.controller.js';

export const usersRouter = Router();

usersRouter.get('/me', controller.getMe);
usersRouter.get('/users', allowAnyPermission('team.view', 'team.manage'), controller.getTeam);
usersRouter.get(
  '/users/:membershipId/profile',
  allowAnyPermission('team.view', 'team.manage'),
  controller.getTeamMemberProfile
);
// Consulta explicativa: muestra qué puede hacer un usuario y por qué. No
// permite actuar en su nombre ni ejecutar nada.
usersRouter.get(
  '/users/:membershipId/access-matrix',
  allowAnyPermission('team.view', 'team.manage', 'roles.view'),
  controller.getTeamMemberAccessMatrix
);
usersRouter.post('/users/role-assignments', allowPermission('team.manage'), changeRoleAssignments);

usersRouter.post('/users', allowPermission('team.manage'), controller.postTeam);
usersRouter.put('/users/:membershipId/roles/:roleId', allowPermission('team.manage'), controller.putMemberRole);
usersRouter.delete('/users/:membershipId/roles/:roleId', allowPermission('team.manage'), controller.deleteMemberRole);
usersRouter.patch('/users/:membershipId', allowPermission('team.manage'), controller.patchTeamByMembershipId);
usersRouter.patch('/users/:membershipId/operational-function', allowPermission('team.manage'), controller.patchOperationalFunction);
usersRouter.post('/users/:membershipId/reset-password', allowPermission('team.password.reset'), controller.postTeamByMembershipIdResetPassword);
usersRouter.post('/users/transfer-ownership', allowTenantOwner, controller.postTeamTransferOwnership);
