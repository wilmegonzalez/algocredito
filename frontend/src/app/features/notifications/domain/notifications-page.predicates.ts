import type {
  AppNotification,
  NotificationAudience
} from '../models/notifications.models';
import { notificationAudienceKey } from './notifications-page.mappers';

const ADVANCE_NOTIFICATION_EVENTS = new Set([
  'INSTALLMENT_DUE_SOON',
  'COLLECTION_TASK_DUE',
  'PAYMENT_PROMISE_DUE'
]);

export function isNotificationConfigurationRoute(url: string): boolean {
  return url.startsWith('/configuracion/notificaciones');
}

export function supportsNotificationAdvance(eventType: string): boolean {
  return ADVANCE_NOTIFICATION_EVENTS.has(eventType);
}

export function isNotificationUnread(
  notification: Pick<AppNotification, 'readAt'>
): boolean {
  return !notification.readAt;
}

export function canOpenNotification(openingId: string): boolean {
  return !openingId;
}

export function canMarkAllNotificationsRead(
  markingAll: boolean,
  unreadCount: number
): boolean {
  return !markingAll && Boolean(unreadCount);
}

export function hasNotificationRecipientSelection(
  selection: string | undefined
): selection is string {
  return Boolean(selection);
}

export function hasNotificationAudience(
  audiences: readonly NotificationAudience[],
  audience: NotificationAudience
): boolean {
  const key = notificationAudienceKey(audience);
  return audiences.some((item) => notificationAudienceKey(item) === key);
}
