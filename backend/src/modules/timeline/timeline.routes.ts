import { Router } from 'express';
import { allowAnyPermission } from '../../core/security/auth.middleware.js';
import * as controller from './timeline.controller.js';

export const timelineRouter = Router();

// La historia de un expediente se lee con permiso de ver ese expediente:
// no expone nada que la ficha no muestre ya, solo lo reúne.
timelineRouter.get(
  '/timeline/:entityKind/:entityId',
  allowAnyPermission('clients.view', 'loans.view'),
  controller.getEntityTimeline
);
