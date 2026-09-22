import type { PoolClient } from 'pg';
import type { NotificationAudience } from './notification-events.js';

/**
 * Avisos que conserva la bandeja de cada persona.
 *
 * Pasado ese punto una notificación ya no informa de nada: o se leyó, o
 * quedó tan atrás que nadie va a volver a ella. Lo que sí importa —pagos,
 * auditoría, caja, historial de responsables— vive en sus propias tablas y
 * no depende de esta.
 */
export const NOTIFICATION_HISTORY_LIMIT = 100;

export interface NotificationDelivery {
  id: string;
  tenant_id: string;
  event_type: string;
  actor_user_id: string | null;
  affected_user_id: string | null;
  assigned_user_id: string | null;
  title: string;
  body: string;
  resource_type: string | null;
  resource_id: string | null;
  action_url: string | null;
  metadata: Record<string, unknown>;
}

export interface NotificationChannel {
  readonly name: string;
  deliver(
    client: PoolClient,
    event: NotificationDelivery,
    audiences: NotificationAudience[]
  ): Promise<number>;
}

export class InAppNotificationChannel implements NotificationChannel {
  readonly name = 'IN_APP';

  async deliver(
    client: PoolClient,
    event: NotificationDelivery,
    audiences: NotificationAudience[]
  ): Promise<number> {
    const memberships = await client.query(
      `SELECT membership.user_id AS "userId",
              membership.role_id AS "roleId",
              role.code AS "roleCode",
              role.is_owner AS "isOwner"
       FROM memberships membership
       JOIN roles role
         ON role.tenant_id = membership.tenant_id
        AND role.id = membership.role_id
       JOIN users user_account ON user_account.id = membership.user_id
       WHERE membership.tenant_id = $1
         AND membership.is_active = true
         AND user_account.is_active = true`,
      [event.tenant_id]
    );
    const recipients = new Set<string>();
    for (const membership of memberships.rows) {
      for (const audience of audiences) {
        if (
          (audience.type === 'OWNER' && membership.isOwner)
          || (audience.type === 'ADMIN' && membership.roleCode === 'ADMIN')
          || (
            audience.type === 'ASSIGNED_COLLECTOR'
            && event.assigned_user_id === membership.userId
          )
          || (
            audience.type === 'AFFECTED_USER'
            && event.affected_user_id === membership.userId
          )
          || (audience.type === 'ACTOR' && event.actor_user_id === membership.userId)
          || (audience.type === 'ROLE' && audience.roleId === membership.roleId)
          || (audience.type === 'USER' && audience.userId === membership.userId)
        ) {
          recipients.add(membership.userId);
        }
      }
    }
    if (!recipients.size) return 0;
    const preferences = await client.query(
      `SELECT preference.user_id AS "userId", preference.enabled,
              setting.is_mandatory AS mandatory
       FROM notification_user_preferences preference
       JOIN notification_event_settings setting
         ON setting.tenant_id = preference.tenant_id
        AND setting.event_type = preference.event_type
       WHERE preference.tenant_id = $1
         AND preference.event_type = $2
         AND preference.user_id = ANY($3::uuid[])`,
      [event.tenant_id, event.event_type, [...recipients]]
    );
    for (const preference of preferences.rows) {
      if (!preference.mandatory && !preference.enabled) {
        recipients.delete(preference.userId);
      }
    }
    if (!recipients.size) return 0;
    const inserted = await client.query(
      `INSERT INTO notifications (
         tenant_id, recipient_user_id, outbox_id, event_type,
         title, body, resource_type, resource_id, action_url, metadata
       )
       SELECT $1, recipient_id, $2, $3, $4, $5, $6, $7, $8, $9::jsonb
       FROM unnest($10::uuid[]) AS recipient_id
       ON CONFLICT (outbox_id, recipient_user_id) DO NOTHING`,
      [
        event.tenant_id,
        event.id,
        event.event_type,
        event.title,
        event.body,
        event.resource_type,
        event.resource_id,
        event.action_url,
        JSON.stringify(event.metadata ?? {}),
        [...recipients]
      ]
    );
    // La bandeja conserva solo los avisos recientes de cada persona: una
    // notificación es un recordatorio, no un registro contable, y sin
    // límite la tabla crece para siempre. Solo se poda a quien acaba de
    // recibir algo, así el coste va con el propio envío.
    for (const recipientId of recipients) {
      await client.query(
        'SELECT prune_notifications_075($1, $2, $3)',
        [event.tenant_id, recipientId, NOTIFICATION_HISTORY_LIMIT]
      );
    }
    return inserted.rowCount ?? 0;
  }
}

/**
 * Encola push desde las notificaciones ya materializadas por IN_APP.
 * No copia el evento ni habla con Firebase dentro de la transacción: solo
 * enlaza la notificación oficial con los dispositivos de sesiones móviles
 * aún vigentes. La entrega externa ocurre después y puede reintentarse sola.
 */
export class PushQueueNotificationChannel implements NotificationChannel {
  readonly name = 'PUSH_QUEUE';

  async deliver(
    client: PoolClient,
    event: NotificationDelivery,
    _audiences: NotificationAudience[]
  ): Promise<number> {
    const result = await client.query(
      `INSERT INTO notification_push_deliveries (
         tenant_id, notification_id, device_id
       )
       SELECT notification.tenant_id, notification.id, device.id
       FROM notifications notification
       JOIN mobile_push_devices device
         ON device.tenant_id = notification.tenant_id
        AND device.user_id = notification.recipient_user_id
        AND device.is_active = true
       JOIN auth_sessions session
         ON session.id = device.auth_session_id
        AND session.tenant_id = device.tenant_id
        AND session.user_id = device.user_id
        AND session.client_type = 'mobile'
        AND session.revoked_at IS NULL
        AND session.expires_at > CURRENT_TIMESTAMP
       WHERE notification.tenant_id = $1
         AND notification.outbox_id = $2
       ON CONFLICT (notification_id, device_id) DO NOTHING`,
      [event.tenant_id, event.id]
    );
    return result.rowCount ?? 0;
  }
}
