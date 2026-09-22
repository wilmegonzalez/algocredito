import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './companies.controller.js';

export const companiesRouter = Router();

companiesRouter.get('/organization-settings', allowPermission('organization.view'), controller.getOrganizationSettings);
companiesRouter.patch('/organization-settings', allowPermission('organization.manage'), controller.patchOrganizationSettings);
