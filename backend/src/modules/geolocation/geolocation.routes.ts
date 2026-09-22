import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './geolocation.controller.js';

export const geolocationRouter = Router();

geolocationRouter.get(
  '/geolocation/settings',
  allowPermission('geolocation.view'),
  controller.getSettings
);
geolocationRouter.put(
  '/geolocation/settings',
  allowPermission('geolocation.manage'),
  controller.putSettings
);
geolocationRouter.get(
  '/geolocation/records',
  allowPermission('geolocation.view'),
  controller.getRecords
);
geolocationRouter.post(
  '/geolocation/records',
  allowPermission('geolocation.capture'),
  controller.postRecord
);
geolocationRouter.post(
  '/geolocation/records/:id/corrections',
  allowPermission('geolocation.capture'),
  controller.postCorrection
);
geolocationRouter.post(
  '/geolocation/records/:id/verification',
  allowPermission('geolocation.verify'),
  controller.postVerification
);

