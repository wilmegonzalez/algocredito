import { Router } from 'express';
import { allowPermission } from '../../core/security/auth.middleware.js';
import * as controller from './notifications.controller.js';

export const notificationsRouter = Router();

notificationsRouter.get(
  '/notifications',
  allowPermission('notifications.view'),
  controller.getNotifications
);
notificationsRouter.get(
  '/notifications/unread-count',
  allowPermission('notifications.view'),
  controller.getUnreadCount
);
notificationsRouter.post(
  '/notifications/read-all',
  allowPermission('notifications.view'),
  controller.postMarkAllRead
);
notificationsRouter.post(
  '/notifications/:notificationId/open',
  allowPermission('notifications.view'),
  controller.postOpenNotification
);
notificationsRouter.get(
  '/notification-settings',
  allowPermission('notifications.view'),
  controller.getNotificationSettings
);
notificationsRouter.put(
  '/notification-preferences/:eventType',
  allowPermission('notifications.view'),
  controller.putNotificationPreference
);
notificationsRouter.put(
  '/notification-settings/:eventType',
  allowPermission('notifications.manage'),
  controller.putNotificationSetting
);
notificationsRouter.put(
  '/mobile-push/device',
  allowPermission('notifications.view'),
  controller.putPushDevice
);
notificationsRouter.delete(
  '/mobile-push/device',
  allowPermission('notifications.view'),
  controller.deletePushDevice
);
