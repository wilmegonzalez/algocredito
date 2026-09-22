import { HttpParams } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { NotificationAudience, NotificationCategory, NotificationSettingsResponse, NotificationsResponse } from '../models/notifications.models';

@Injectable({ providedIn: 'root' })
export class NotificationsApiService extends ApiClient {
  notifications(page = 1, limit = 20, unreadOnly = false, category: NotificationCategory | '' = '') {
      let params = new HttpParams()
        .set('page', page)
        .set('limit', limit)
        .set('unreadOnly', unreadOnly);
      if (category) params = params.set('category', category);
      return this.http.get<NotificationsResponse>(`${this.base}/notifications`, { params });
    }

  unreadNotificationCount() {
      return this.http.get<{ unreadCount: number; actionCount?: number }>(
        `${this.base}/notifications/unread-count`
      );
    }

  openNotification(notificationId: string) {
      return this.http.post<{ url: string }>(
        `${this.base}/notifications/${notificationId}/open`,
        {}
      );
    }

  markAllNotificationsRead() {
      return this.http.post<{ updated: number }>(
        `${this.base}/notifications/read-all`,
        {}
      );
    }

  notificationSettings() {
      return this.http.get<NotificationSettingsResponse>(
        `${this.base}/notification-settings`
      );
    }

  updateNotificationSetting(
      eventType: string,
      enabled: boolean,
      mandatory: boolean,
      advanceDays: number,
      audiences: NotificationAudience[]
    ) {
      return this.http.put(
        `${this.base}/notification-settings/${encodeURIComponent(eventType)}`,
        { enabled, mandatory, advanceDays, audiences }
      );
    }

  updateNotificationPreference(eventType: string, enabled: boolean) {
      return this.http.put(
        `${this.base}/notification-preferences/${encodeURIComponent(eventType)}`,
        { enabled }
      );
    }
}
