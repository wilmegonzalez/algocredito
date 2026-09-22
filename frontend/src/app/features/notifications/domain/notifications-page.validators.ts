import type { NotificationEventSetting } from '../models/notifications.models';

export function notificationSettingValidationError(
  setting: Pick<NotificationEventSetting, 'audiences'>
): string {
  return setting.audiences.length
    ? ''
    : 'Selecciona al menos un destinatario.';
}
