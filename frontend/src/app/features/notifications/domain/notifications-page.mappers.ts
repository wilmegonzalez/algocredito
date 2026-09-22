import type {
  AppNotification,
  NotificationAudience,
  NotificationEventSetting,
  NotificationsResponse
} from '../models/notifications.models';
import type {
  NotificationAudienceDirectory,
  NotificationListView,
  NotificationPreferenceUpdate,
  NotificationSettingUpdate
} from './notifications-page.types';

const FIXED_AUDIENCE_LABELS: Record<string, string> = {
  OWNER: 'Propietario',
  ADMIN: 'Administradores',
  ASSIGNED_COLLECTOR: 'Cobrador asignado',
  AFFECTED_USER: 'Usuario afectado',
  ACTOR: 'Actor'
};

export function notificationListView(
  response: NotificationsResponse
): NotificationListView {
  return {
    items: response.items,
    unreadCount: response.unreadCount,
    total: response.pagination.total,
    totalPages: response.pagination.totalPages
  };
}

export function notificationAudienceKey(
  audience: NotificationAudience
): string {
  if (audience.type === 'ROLE') return `ROLE:${audience.roleId}`;
  if (audience.type === 'USER') return `USER:${audience.userId}`;
  return `TYPE:${audience.type}`;
}

export function notificationAudienceLabel(
  audience: NotificationAudience,
  directory: NotificationAudienceDirectory | null
): string {
  if (audience.type === 'ROLE') {
    return `Rol: ${directory?.roles.find((role) => role.id === audience.roleId)?.name ?? 'Desconocido'}`;
  }
  if (audience.type === 'USER') {
    return directory?.users.find((user) => user.id === audience.userId)?.name
      ?? 'Usuario';
  }
  return FIXED_AUDIENCE_LABELS[audience.type];
}

export function notificationAudienceFromSelection(
  selection: string
): NotificationAudience {
  const [kind, id] = selection.split(':');
  if (kind === 'ROLE') return { type: 'ROLE', roleId: id };
  if (kind === 'USER') return { type: 'USER', userId: id };
  return {
    type: id as 'OWNER' | 'ADMIN' | 'ASSIGNED_COLLECTOR' | 'AFFECTED_USER' | 'ACTOR'
  };
}

export function addNotificationAudience(
  audiences: readonly NotificationAudience[],
  audience: NotificationAudience
): NotificationAudience[] {
  const key = notificationAudienceKey(audience);
  return audiences.some((item) => notificationAudienceKey(item) === key)
    ? [...audiences]
    : [...audiences, audience];
}

export function removeNotificationAudience(
  audiences: readonly NotificationAudience[],
  audience: NotificationAudience
): NotificationAudience[] {
  const key = notificationAudienceKey(audience);
  return audiences.filter((item) => notificationAudienceKey(item) !== key);
}

export function notificationSettingUpdate(
  event: NotificationEventSetting
): NotificationSettingUpdate {
  return {
    eventType: event.eventType,
    enabled: event.enabled,
    mandatory: event.mandatory,
    advanceDays: event.advanceDays,
    audiences: event.audiences
  };
}

export function notificationPreferenceUpdate(
  event: Pick<NotificationEventSetting, 'eventType' | 'personalEnabled'>
): NotificationPreferenceUpdate {
  return {
    eventType: event.eventType,
    enabled: event.personalEnabled
  };
}

export function notificationsMarkedRead(
  notifications: readonly AppNotification[],
  readAt: string
): AppNotification[] {
  return notifications.map((notification) => notification.readAt
    ? notification
    : { ...notification, readAt });
}
