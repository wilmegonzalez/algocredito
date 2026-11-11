import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './sod-supervision.controller.js';

/** Supervisión de funciones (C-07, fase 3): solo lectura. El servicio exige además alcance de empresa. */
export const sodSupervisionRouter = Router();

sodSupervisionRouter.get('/sod-supervision', allowPermission('audit.view'), controller.getSodOperations);
sodSupervisionRouter.get('/sod-supervision/export', allowPermission('audit.view'), controller.getSodOperationsCsv);
