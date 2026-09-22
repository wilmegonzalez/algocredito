import type {
  NotificationListQuery,
  NotificationsPageState
} from './notifications-page.types';

export function createNotificationsPageState(): NotificationsPageState {
  return {
    items: [],
    settings: null,
    recipientSelection: {},
    page: 1,
    total: 0,
    totalPages: 1,
    unreadOnly: false,
    loading: true,
    error: '',
    openingId: '',
    markingAll: false,
    settingsLoading: false,
    savingEvent: ''
  };
}

export function createNotificationListQuery(
  page: number,
  unreadOnly: boolean
): NotificationListQuery {
  return { page, limit: 20, unreadOnly };
}
