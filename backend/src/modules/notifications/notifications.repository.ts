import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import {
  NOTIFICATION_EVENT_CATALOG,
  SYSTEM_MANDATORY_NOTIFICATION_EVENTS,
  type NotificationAudience,
  type NotificationEventType
} from './notification-events.js';

export const notificationsRepository = repository;

export async function ensureNotificationSettings(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  const definitions = NOTIFICATION_EVENT_CATALOG.map((event) => ({
    eventType: event.eventType,
    mandatory: SYSTEM_MANDATORY_NOTIFICATION_EVENTS.has(event.eventType),
    advanceDays: event.defaultAdvanceDays ?? 0,
    audiences: event.defaultAudiences
  }));
  await client.query(
    `INSERT INTO notification_event_settings (
       tenant_id, event_type, enabled, is_mandatory, advance_days, audiences
     )
     SELECT $1, item.event_type, true, item.mandatory,
            item.advance_days, item.audiences
     FROM jsonb_to_recordset($2::jsonb) AS item(
       event_type varchar(80),
       mandatory boolean,
       advance_days smallint,
       audiences jsonb
     )
     ON CONFLICT (tenant_id, event_type) DO NOTHING`,
    [tenantId, JSON.stringify(definitions.map((item) => ({
      event_type: item.eventType,
      mandatory: item.mandatory,
      advance_days: item.advanceDays,
      audiences: item.audiences
    })))]
  );
}

/**
 * Lo que la persona puede ver hoy de cada recurso, para la bandeja.
 *
 * Un aviso operativo sobre un préstamo, cobro, cliente o alerta solo muestra
 * su contenido si quien lo lee conserva acceso: permiso del dominio, sucursal
 * (la RLS del contexto de sus sucursales autorizadas), cartera asignada y
 * regla de archivados. Si no, el aviso sigue en la bandeja (historia y
 * contador intactos) pero sin título, texto, recurso ni metadata. Los avisos
 * de la propia cuenta no dependen de un recurso.
 */
export type NotificationAccess = {
  loans: boolean;
  payments: boolean;
  clients: boolean;
  organization: boolean;
  assignedOnly: boolean;
  readArchivedClients: boolean;
  /** 172: alertas de débitos automáticos (permiso de Cuentas). */
  accounts?: boolean;
};

const NOTIFICATION_VISIBLE_SQL = `CASE notification.resource_type
    WHEN 'loan' THEN $7::boolean AND EXISTS (
      SELECT 1 FROM loans visible_loan
       WHERE visible_loan.tenant_id = notification.tenant_id AND visible_loan.id = notification.resource_id
         AND ($11::boolean = false OR visible_loan.assigned_to = $2))
    WHEN 'payment' THEN $8::boolean AND EXISTS (
      SELECT 1 FROM payments visible_payment
        JOIN loans visible_loan
          ON visible_loan.tenant_id = visible_payment.tenant_id AND visible_loan.id = visible_payment.loan_id
       WHERE visible_payment.tenant_id = notification.tenant_id AND visible_payment.id = notification.resource_id
         AND ($11::boolean = false OR visible_loan.assigned_to = $2))
    WHEN 'client' THEN $9::boolean AND EXISTS (
      SELECT 1 FROM clients visible_client
       WHERE visible_client.tenant_id = notification.tenant_id AND visible_client.id = notification.resource_id
         AND ($12::boolean OR (visible_client.is_archived = false AND visible_client.is_anonymized = false))
         AND ($11::boolean = false OR visible_client.assigned_to = $2 OR EXISTS (
           SELECT 1 FROM loans assigned_loan
            WHERE assigned_loan.tenant_id = visible_client.tenant_id
              AND assigned_loan.client_id = visible_client.id AND assigned_loan.assigned_to = $2)))
    WHEN 'operational_alert' THEN $10::boolean
    WHEN 'account_autodebit_alert' THEN $13::boolean AND EXISTS (
      SELECT 1 FROM customer_account_autodebit_alerts visible_alert
        JOIN loans visible_loan
          ON visible_loan.tenant_id = visible_alert.tenant_id AND visible_loan.id = visible_alert.loan_id
       WHERE visible_alert.tenant_id = notification.tenant_id AND visible_alert.id = notification.resource_id
         AND ($11::boolean = false OR visible_loan.assigned_to = $2))
    WHEN 'customer_account' THEN $13::boolean AND EXISTS (
      SELECT 1 FROM customer_accounts visible_account
        LEFT JOIN customer_account_parties visible_holder ON visible_holder.tenant_id = visible_account.tenant_id
         AND visible_holder.account_id = visible_account.id AND visible_holder.role = 'PRIMARY_HOLDER'
         AND visible_holder.valid_until IS NULL
        LEFT JOIN clients visible_client
          ON visible_client.tenant_id = visible_holder.tenant_id AND visible_client.id = visible_holder.client_id
       WHERE visible_account.tenant_id = notification.tenant_id AND visible_account.id = notification.resource_id
         AND ($11::boolean = false OR visible_client.assigned_to = $2 OR EXISTS (
           SELECT 1 FROM loans assigned_loan
            WHERE assigned_loan.tenant_id = visible_client.tenant_id
              AND assigned_loan.client_id = visible_client.id AND assigned_loan.assigned_to = $2)))
    ELSE true
  END`;

export async function listNotifications(
  client: PoolClient,
  tenantId: string,
  userId: string,
  page: number,
  limit: number,
  unreadOnly: boolean,
  eventTypes: string[] = [],
  access: NotificationAccess = {
    loans: false, payments: false, clients: false, organization: false,
    assignedOnly: true, readArchivedClients: false, accounts: false
  },
  actionEventTypes: string[] = []
) {
  const offset = (page - 1) * limit;
  const rows = await client.query(
    `SELECT listed.id, listed."eventType",
            CASE WHEN listed.visible THEN listed.title ELSE 'Aviso no disponible' END AS title,
            CASE WHEN listed.visible THEN listed.body
                 ELSE 'Ya no tienes acceso a la información de este aviso.' END AS body,
            CASE WHEN listed.visible THEN listed."resourceType" END AS "resourceType",
            CASE WHEN listed.visible THEN listed."resourceId" END AS "resourceId",
            CASE WHEN listed.visible THEN listed.metadata ELSE '{}'::jsonb END AS metadata,
            NOT listed.visible AS restricted,
            listed."readAt", listed."createdAt"
       FROM (
         SELECT notification.id,
                notification.event_type AS "eventType",
                notification.title, notification.body,
                notification.resource_type AS "resourceType",
                notification.resource_id AS "resourceId",
                notification.metadata,
                notification.read_at AS "readAt",
                notification.created_at AS "createdAt",
                ${NOTIFICATION_VISIBLE_SQL} AS visible
         FROM notifications notification
         WHERE notification.tenant_id = $1
           AND notification.recipient_user_id = $2
           AND ($3::boolean = false OR notification.read_at IS NULL)
           AND (cardinality($6::text[]) = 0 OR notification.event_type = ANY($6::text[]))
         ORDER BY notification.created_at DESC, notification.id DESC
         LIMIT $4 OFFSET $5
       ) listed
      ORDER BY listed."createdAt" DESC, listed.id DESC`,
    [tenantId, userId, unreadOnly, limit, offset, eventTypes,
      access.loans, access.payments, access.clients, access.organization,
      access.assignedOnly, access.readArchivedClients, access.accounts ?? false]
  );
  const totals = await client.query(
    `SELECT COUNT(*) FILTER (WHERE read_at IS NULL)::int AS unread,
            COUNT(*) FILTER (
              WHERE read_at IS NULL AND event_type = ANY($5::text[])
            )::int AS action,
            COUNT(*) FILTER (
              WHERE ($3::boolean = false OR read_at IS NULL)
                AND (cardinality($4::text[]) = 0 OR event_type = ANY($4::text[]))
            )::int AS total
     FROM notifications
     WHERE tenant_id = $1 AND recipient_user_id = $2`,
    [tenantId, userId, unreadOnly, eventTypes, actionEventTypes]
  );
  const total = Number(totals.rows[0]?.total ?? 0);
  return {
    items: rows.rows,
    unreadCount: Number(totals.rows[0]?.unread ?? 0),
    // Mismo conteo que /unread-count: la lista y el icono no se contradicen.
    actionCount: Number(totals.rows[0]?.action ?? 0),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
}

export async function unreadCount(
  client: PoolClient,
  tenantId: string,
  userId: string,
  actionEventTypes: string[] = []
): Promise<{ count: number; action: number }> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS count,
            COUNT(*) FILTER (WHERE event_type = ANY($3::text[]))::int AS action
     FROM notifications
     WHERE tenant_id = $1
       AND recipient_user_id = $2
       AND read_at IS NULL`,
    [tenantId, userId, actionEventTypes]
  );
  return {
    count: Number(result.rows[0]?.count ?? 0),
    action: Number(result.rows[0]?.action ?? 0)
  };
}

export async function markNotificationRead(
  client: PoolClient,
  tenantId: string,
  userId: string,
  notificationId: string
) {
  const result = await client.query(
    `UPDATE notifications
     SET read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
     WHERE tenant_id = $1
       AND recipient_user_id = $2
       AND id = $3
     RETURNING id, event_type AS "eventType", resource_type AS "resourceType",
               resource_id AS "resourceId", action_url AS "actionUrl",
               read_at AS "readAt"`,
    [tenantId, userId, notificationId]
  );
  return result.rows[0] ?? null;
}

export async function markAllNotificationsRead(
  client: PoolClient,
  tenantId: string,
  userId: string
): Promise<number> {
  const result = await client.query(
    `UPDATE notifications
     SET read_at = CURRENT_TIMESTAMP
     WHERE tenant_id = $1
       AND recipient_user_id = $2
       AND read_at IS NULL`,
    [tenantId, userId]
  );
  return result.rowCount ?? 0;
}

export async function notificationSettings(
  client: PoolClient,
  tenantId: string,
  userId: string,
  includeDirectory: boolean
) {
  await ensureNotificationSettings(client, tenantId);
  const settings = await client.query(
    `SELECT setting.event_type AS "eventType", setting.enabled,
            setting.is_mandatory AS mandatory,
            setting.advance_days AS "advanceDays",
            setting.audiences, preference.enabled AS "personalEnabled",
            setting.updated_at AS "updatedAt"
     FROM notification_event_settings setting
     LEFT JOIN notification_user_preferences preference
       ON preference.tenant_id = setting.tenant_id
      AND preference.event_type = setting.event_type
      AND preference.user_id = $2
     WHERE setting.tenant_id = $1`,
    [tenantId, userId]
  );
  if (!includeDirectory) {
    return { settings: settings.rows, roles: [], users: [] };
  }
  const roles = await client.query(
    `SELECT id, code, name
     FROM roles
     WHERE tenant_id = $1
     ORDER BY is_owner DESC, name`,
    [tenantId]
  );
  const users = await client.query(
    `SELECT user_account.id, user_account.name, user_account.email
     FROM memberships membership
     JOIN users user_account ON user_account.id = membership.user_id
     WHERE membership.tenant_id = $1
       AND membership.is_active = true
       AND user_account.is_active = true
     ORDER BY user_account.name`,
    [tenantId]
  );
  return { settings: settings.rows, roles: roles.rows, users: users.rows };
}

export async function validateAudienceReferences(
  client: PoolClient,
  tenantId: string,
  audiences: NotificationAudience[]
): Promise<boolean> {
  const roleIds = audiences
    .filter((item): item is Extract<NotificationAudience, { type: 'ROLE' }> =>
      item.type === 'ROLE')
    .map((item) => item.roleId);
  const userIds = audiences
    .filter((item): item is Extract<NotificationAudience, { type: 'USER' }> =>
      item.type === 'USER')
    .map((item) => item.userId);
  const roles = await client.query(
    `SELECT COUNT(*)::int AS count
     FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, roleIds]
  );
  const users = await client.query(
    `SELECT COUNT(DISTINCT user_id)::int AS count
     FROM memberships
     WHERE tenant_id = $1 AND is_active = true
       AND user_id = ANY($2::uuid[])`,
    [tenantId, userIds]
  );
  return Number(roles.rows[0]?.count ?? 0) === roleIds.length
    && Number(users.rows[0]?.count ?? 0) === userIds.length;
}

export async function saveNotificationSetting(
  client: PoolClient,
  tenantId: string,
  actorUserId: string,
  eventType: NotificationEventType,
  enabled: boolean,
  mandatory: boolean,
  advanceDays: number,
  audiences: NotificationAudience[]
) {
  const result = await client.query(
    `INSERT INTO notification_event_settings (
       tenant_id, event_type, enabled, is_mandatory, advance_days,
       audiences, updated_by
     )
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (tenant_id, event_type)
     DO UPDATE SET enabled = EXCLUDED.enabled,
                   is_mandatory = EXCLUDED.is_mandatory,
                   advance_days = EXCLUDED.advance_days,
                   audiences = EXCLUDED.audiences,
                   updated_by = EXCLUDED.updated_by,
                   updated_at = CURRENT_TIMESTAMP
     RETURNING event_type AS "eventType", enabled,
               is_mandatory AS mandatory, advance_days AS "advanceDays",
               audiences,
               updated_at AS "updatedAt"`,
    [
      tenantId, eventType, enabled, mandatory, advanceDays,
      JSON.stringify(audiences), actorUserId
    ]
  );
  return result.rows[0];
}

export async function saveNotificationPreference(
  client: PoolClient,
  tenantId: string,
  userId: string,
  eventType: NotificationEventType,
  enabled: boolean
) {
  await ensureNotificationSettings(client, tenantId);
  const setting = await client.query(
    `SELECT enabled, is_mandatory AS mandatory
     FROM notification_event_settings
     WHERE tenant_id = $1 AND event_type = $2
     FOR UPDATE`,
    [tenantId, eventType]
  );
  if (!setting.rowCount) return { error: 'NOT_FOUND' } as const;
  if (setting.rows[0].mandatory && !enabled) {
    return { error: 'MANDATORY' } as const;
  }
  const saved = await client.query(
    `INSERT INTO notification_user_preferences (
       tenant_id, user_id, event_type, enabled
     )
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tenant_id, user_id, event_type)
     DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = CURRENT_TIMESTAMP
     RETURNING event_type AS "eventType", enabled,
               updated_at AS "updatedAt"`,
    [tenantId, userId, eventType, enabled]
  );
  return saved.rows[0];
}

export async function resourceExistsForUser(
  client: PoolClient,
  data: {
    tenantId: string;
    userId: string;
    resourceType: string | null;
    resourceId: string | null;
    assignedOnly: boolean;
  }
): Promise<boolean> {
  if (!data.resourceType || !data.resourceId || data.resourceType === 'profile') {
    return true;
  }
  if (data.resourceType === 'loan') {
    const result = await client.query(
      `SELECT 1 FROM loans
       WHERE tenant_id = $1 AND id = $2
         AND ($3::boolean = false OR assigned_to = $4)`,
      [data.tenantId, data.resourceId, data.assignedOnly, data.userId]
    );
    return Boolean(result.rowCount);
  }
  if (data.resourceType === 'client') {
    const result = await client.query(
      `SELECT 1 FROM clients
       WHERE tenant_id = $1 AND id = $2
         AND ($3::boolean = false OR assigned_to = $4)`,
      [data.tenantId, data.resourceId, data.assignedOnly, data.userId]
    );
    return Boolean(result.rowCount);
  }
  if (data.resourceType === 'payment') {
    const result = await client.query(
      `SELECT 1
       FROM payments payment
       JOIN loans loan
         ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
       WHERE payment.tenant_id = $1 AND payment.id = $2
         AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [data.tenantId, data.resourceId, data.assignedOnly, data.userId]
    );
    return Boolean(result.rowCount);
  }
  if (data.resourceType === 'account_autodebit_alert') {
    const result = await client.query(
      `SELECT 1 FROM customer_account_autodebit_alerts alert
         JOIN loans loan ON loan.tenant_id = alert.tenant_id AND loan.id = alert.loan_id
       WHERE alert.tenant_id = $1 AND alert.id = $2
         AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [data.tenantId, data.resourceId, data.assignedOnly, data.userId]
    );
    return Boolean(result.rowCount);
  }
  if (data.resourceType === 'customer_account') {
    const result = await client.query(
      `SELECT 1 FROM customer_accounts account
         LEFT JOIN customer_account_parties holder ON holder.tenant_id = account.tenant_id AND holder.account_id = account.id
          AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
         LEFT JOIN clients holder_client ON holder_client.tenant_id = holder.tenant_id AND holder_client.id = holder.client_id
       WHERE account.tenant_id = $1 AND account.id = $2
         AND ($3::boolean = false OR holder_client.assigned_to = $4 OR EXISTS (
           SELECT 1 FROM loans assigned_loan
            WHERE assigned_loan.tenant_id = holder_client.tenant_id
              AND assigned_loan.client_id = holder_client.id AND assigned_loan.assigned_to = $4))`,
      [data.tenantId, data.resourceId, data.assignedOnly, data.userId]
    );
    return Boolean(result.rowCount);
  }
  if (data.resourceType === 'operational_alert') {
    const result = await client.query(
      `SELECT 1 FROM operational_alerts
       WHERE tenant_id = $1 AND id = $2`,
      [data.tenantId, data.resourceId]
    );
    return Boolean(result.rowCount);
  }
  return false;
}
