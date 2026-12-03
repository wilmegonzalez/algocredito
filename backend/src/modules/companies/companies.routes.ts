import { Router, raw } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './companies.controller.js';
import { REPORT_LOGO_MAX_BYTES, uploadReportLogo } from './report-logo.service.js';

export const companiesRouter = Router();

companiesRouter.get('/organization-settings', allowPermission('organization.view'), controller.getOrganizationSettings);
companiesRouter.patch('/organization-settings', allowPermission('organization.manage'), controller.patchOrganizationSettings);
companiesRouter.post('/organization-settings/report-logo', allowPermission('organization.manage'),
  raw({ type: 'image/jpeg', limit: REPORT_LOGO_MAX_BYTES }), uploadReportLogo);
