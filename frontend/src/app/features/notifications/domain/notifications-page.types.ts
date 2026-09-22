import type {
  AppNotification,
  NotificationAudience,
  NotificationSettingsResponse
} from '../models/notifications.models';

export interface NotificationsPageState {
  items: AppNotification[];
  settings: NotificationSettingsResponse | null;
  recipientSelection: Record<string, string>;
  page: number;
  total: number;
  totalPages: number;
  unreadOnly: boolean;
  loading: boolean;
  error: string;
  openingId: string;
  markingAll: boolean;
  settingsLoading: boolean;
  savingEvent: string;
}

export interface NotificationListView {
  items: AppNotification[];
  unreadCount: number;
  total: number;
  totalPages: number;
}

export interface NotificationListQuery {
  page: number;
  limit: number;
  unreadOnly: boolean;
}

export interface NotificationSettingUpdate {
  eventType: string;
  enabled: boolean;
  mandatory: boolean;
  advanceDays: number;
  audiences: NotificationAudience[];
}

export interface NotificationPreferenceUpdate {
  eventType: string;
  enabled: boolean;
}

export type NotificationAudienceDirectory = Pick<
  NotificationSettingsResponse,
  'roles' | 'users'
>;
