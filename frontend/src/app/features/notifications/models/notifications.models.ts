/**
 * Tres bandejas: lo que pide algo de la persona, lo que solo informa y lo
 * de seguridad/administración. Lo decide el servidor por tipo de evento.
 */
export type NotificationCategory = 'ACTION' | 'INFO' | 'SYSTEM';

export interface AppNotification {
  id: string;
  eventType: string;
  category?: NotificationCategory;
  title: string;
  body: string;
  resourceType?: string;
  resourceId?: string;
  metadata: Record<string, unknown>;
  /** El servidor oculta el contenido si la persona ya no puede ver el recurso. */
  restricted?: boolean;
  readAt?: string;
  createdAt: string;
}

export interface NotificationsResponse {
  hasComplianceTasks?: boolean;
  hasCollateralTasks?: boolean;
  items: AppNotification[];
  unreadCount: number;
  actionCount?: number;
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export type NotificationAudience =
  | { type: 'OWNER' | 'ADMIN' | 'ASSIGNED_COLLECTOR' | 'AFFECTED_USER' | 'ACTOR' }
  | { type: 'ROLE'; roleId: string }
  | { type: 'USER'; userId: string };

export interface NotificationEventSetting {
  eventType: string;
  label: string;
  description: string;
  enabled: boolean;
  mandatory: boolean;
  systemMandatory: boolean;
  advanceDays: number;
  personalEnabled: boolean;
  audiences: NotificationAudience[];
  updatedAt?: string;
}

export interface NotificationSettingsResponse {
  events: NotificationEventSetting[];
  roles: Array<{ id: string; code: string; name: string }>;
  users: Array<{ id: string; name: string; email: string }>;
  canManageCompany: boolean;
}
