import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './numbering.controller.js';
export const numberingRouter = Router();
numberingRouter.get('/numbering', allowPermission('organization.manage'), controller.list);
numberingRouter.post('/numbering/preview', allowPermission('organization.manage'), controller.preview);
numberingRouter.put('/numbering', allowPermission('organization.manage'), controller.update);
