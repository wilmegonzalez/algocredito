import type { RequestHandler } from 'express';
import * as service from './notifications.service.js';
import * as mobilePush from './mobile-push.service.js';

export const getNotifications: RequestHandler = (req, res, next) =>
  service.getNotifications(req, res, next);
export const getUnreadCount: RequestHandler = (req, res, next) =>
  service.getUnreadCount(req, res, next);
export const postOpenNotification: RequestHandler = (req, res, next) =>
  service.postOpenNotification(req, res, next);
export const postMarkAllRead: RequestHandler = (req, res, next) =>
  service.postMarkAllRead(req, res, next);
export const getNotificationSettings: RequestHandler = (req, res, next) =>
  service.getNotificationSettings(req, res, next);
export const putNotificationSetting: RequestHandler = (req, res, next) =>
  service.putNotificationSetting(req, res, next);
export const putNotificationPreference: RequestHandler = (req, res, next) =>
  service.putNotificationPreference(req, res, next);
export const putPushDevice: RequestHandler = (req, res, next) =>
  mobilePush.putPushDevice(req, res, next);
export const deletePushDevice: RequestHandler = (req, res, next) =>
  mobilePush.deletePushDevice(req, res, next);
