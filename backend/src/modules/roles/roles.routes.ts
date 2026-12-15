import { Router } from 'express';
import { allowAnyPermission, allowPermission } from '../../core/security/auth.middleware.js';
import { permissionAudit } from './permission-audit.service.js';
import * as controller from './roles.controller.js';

export const rolesRouter = Router();

rolesRouter.get('/roles/permissions/audit', allowPermission('roles.view'), allowPermission('team.view'), permissionAudit);
rolesRouter.get('/roles', allowAnyPermission('roles.view', 'team.manage'), controller.getRoles);
rolesRouter.post('/roles', allowPermission('roles.manage'), controller.postRoles);
rolesRouter.patch('/roles/:roleId', allowPermission('roles.manage'), controller.patchRolesByRoleId);
rolesRouter.delete('/roles/:roleId', allowPermission('roles.manage'), controller.deleteRolesByRoleId);
