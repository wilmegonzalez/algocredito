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
  aggregate_type?: string | null;
  aggregate_id?: string | null;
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

/** Permiso para ver el recurso de un aviso: el mismo que exige abrirlo. */
const RESOURCE_PERMISSION: Readonly<Record<string, string>> = {
  loan: 'loans.view',
  client: 'clients.view',
  payment: 'payments.view',
  operational_alert: 'organization.view',
  report_export: 'reports.view',
  account_autodebit_alert: 'accounts.view',
  customer_account: 'accounts.view'
};

/**
 * Deja solo a quien hoy puede ver el recurso del aviso.
 *
 * Los destinatarios salen de la configuración (propietario, ADMIN, gestor
 * asignado, un rol, un usuario), pero un aviso sobre un cobro, un préstamo o
 * un cliente cuenta algo de ese recurso: no puede llegar a quien no lo vería
 * en su pantalla. Se aplican las reglas de siempre, evaluadas al entregar:
 * - el permiso del dominio (el mismo que exige abrir el aviso);
 * - la sucursal del recurso (propietario o `branches.view-all`, o asignación
 *   vigente a esa sucursal);
 * - la cartera asignada por política individual o por permiso efectivo.
 * Los avisos de la propia cuenta (perfil) no dependen de un recurso.
 */
async function recipientsWhoCanSee(
  client: PoolClient,
  event: NotificationDelivery,
  recipients: string[]
): Promise<string[]> {
  const permission = RESOURCE_PERMISSION[event.resource_type ?? ''];
  if (!permission) return recipients;
  let branchId: string | null = null;
  let assignedTo: string | null = null;
  let clientId: string | null = null;
  if (event.resource_type === 'loan' && event.resource_id) {
    const loan = await client.query(
      `SELECT servicing_branch_id AS "branchId", assigned_to AS "assignedTo", client_id AS "clientId"
         FROM loans WHERE tenant_id = $1 AND id = $2`,
      [event.tenant_id, event.resource_id]
    );
    if (!loan.rowCount) return [];
    ({ branchId, assignedTo } = loan.rows[0]);
  } else if (event.resource_type === 'payment' && event.resource_id) {
    const payment = await client.query(
      `SELECT payment.collection_branch_id AS "branchId", loan.assigned_to AS "assignedTo"
         FROM payments payment
         JOIN loans loan ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
        WHERE payment.tenant_id = $1 AND payment.id = $2`,
      [event.tenant_id, event.resource_id]
    );
    if (!payment.rowCount) return [];
    ({ branchId, assignedTo } = payment.rows[0]);
  } else if (event.resource_type === 'account_autodebit_alert' && event.resource_id) {
    // La sucursal es la de la cuenta; la cartera, la del préstamo.
    const alert = await client.query(
      `SELECT alert.branch_id AS "branchId", loan.assigned_to AS "assignedTo"
         FROM customer_account_autodebit_alerts alert
         JOIN loans loan ON loan.tenant_id = alert.tenant_id AND loan.id = alert.loan_id
        WHERE alert.tenant_id = $1 AND alert.id = $2`,
      [event.tenant_id, event.resource_id]
    );
    if (!alert.rowCount) return [];
    ({ branchId, assignedTo } = alert.rows[0]);
  } else if (event.resource_type === 'customer_account' && event.resource_id) {
    // Sucursal de la cuenta; cartera, la del titular vigente (mismo criterio que el alcance de Cuentas).
    const account = await client.query(
      `SELECT a.branch_id AS "branchId", holder_client.assigned_to AS "assignedTo", holder_client.id AS "clientId"
         FROM customer_accounts a
         LEFT JOIN customer_account_parties holder ON holder.tenant_id = a.tenant_id AND holder.account_id = a.id
          AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
         LEFT JOIN clients holder_client ON holder_client.tenant_id = holder.tenant_id AND holder_client.id = holder.client_id
        WHERE a.tenant_id = $1 AND a.id = $2`,
      [event.tenant_id, event.resource_id]
    );
    if (!account.rowCount) return [];
    ({ branchId, assignedTo, clientId } = account.rows[0]);
  } else if (event.resource_type === 'client' && event.resource_id) {
    const owner = await client.query(
      `SELECT servicing_branch_id AS "branchId", assigned_to AS "assignedTo"
         FROM clients WHERE tenant_id = $1 AND id = $2`,
      [event.tenant_id, event.resource_id]
    );
    if (!owner.rowCount) return [];
    ({ branchId, assignedTo } = owner.rows[0]);
    clientId = event.resource_id;
  }
  const visible = await client.query<{ userId: string }>(
    `SELECT membership.user_id AS "userId"
       FROM memberships membership
       CROSS JOIN LATERAL (
         SELECT membership_effective_permissions_058(membership.tenant_id, membership.id) AS permissions
       ) effective
      WHERE membership.tenant_id = $1
        AND membership.user_id = ANY($2::uuid[])
        AND membership.is_active = true
        AND ('*' = ANY(effective.permissions) OR $3 = ANY(effective.permissions))
        AND ($4::uuid IS NULL
          OR membership_is_owner_237(membership.tenant_id,membership.id)
          OR '*' = ANY(effective.permissions)
          OR 'branches.view-all' = ANY(effective.permissions)
          OR EXISTS (
            SELECT 1 FROM user_branch_assignments assignment
              JOIN branches branch
                ON branch.tenant_id = assignment.tenant_id AND branch.id = assignment.branch_id
             WHERE assignment.tenant_id = membership.tenant_id
               AND assignment.user_id = membership.user_id
               AND assignment.branch_id = $4::uuid
               AND assignment.revoked_at IS NULL
               AND branch.status = 'ACTIVE' AND branch.archived_at IS NULL))
        AND (membership.user_id = $7::uuid
          OR NOT (membership.assigned_portfolio_scope OR 'portfolio.assigned' = ANY(effective.permissions))
          OR membership.user_id = $5::uuid
          OR ($6::uuid IS NOT NULL AND EXISTS (
            SELECT 1 FROM loans assigned_loan
             WHERE assigned_loan.tenant_id = membership.tenant_id
               AND assigned_loan.client_id = $6::uuid
               AND assigned_loan.assigned_to = membership.user_id)))`,
    [event.tenant_id, recipients, permission, branchId, assignedTo, clientId,
      event.resource_type === 'report_export' ? event.affected_user_id : null]
  );
  return visible.rows.map((row) => row.userId);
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
              ARRAY(SELECT link.role_id FROM membership_roles link
                WHERE (link.tenant_id,link.membership_id)=(membership.tenant_id,membership.id)) AS "roleIds",
              ('organization.manage'=ANY(membership_effective_permissions_058(membership.tenant_id,membership.id))) AS "adminAudience",
              membership_is_owner_237(membership.tenant_id,membership.id) AS "isOwner"
       FROM memberships membership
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
          || (audience.type === 'ADMIN' && membership.adminAudience)
          || (
            audience.type === 'ASSIGNED_COLLECTOR'
            && event.assigned_user_id === membership.userId
          )
          || (
            audience.type === 'AFFECTED_USER'
            && event.affected_user_id === membership.userId
          )
          || (audience.type === 'ACTOR' && event.actor_user_id === membership.userId)
          || (audience.type === 'ROLE' && membership.roleIds.includes(audience.roleId))
          || (audience.type === 'USER' && audience.userId === membership.userId)
        ) {
          recipients.add(membership.userId);
        }
      }
    }
    if (!recipients.size) return 0;
    const allowed = new Set(await recipientsWhoCanSee(client, event, [...recipients]));
    for (const recipientId of [...recipients]) {
      if (!allowed.has(recipientId)) recipients.delete(recipientId);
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
      await pruneInbox(client, event.tenant_id, recipientId);
    }
    return inserted.rowCount ?? 0;
  }
}

/**
 * Poda la bandeja de una persona a sus NOTIFICATION_HISTORY_LIMIT avisos más
 * recientes sin perder entregas push.
 *
 * La regla vive en una sola autoridad, la función de base
 * `prune_notifications_075` (corregida en la 151, auditoría 13.4): los más
 * recientes por fecha e id, salvo avisos con una entrega push PENDING,
 * PROCESSING o FAILED con intentos por delante, que la clave en cascada de la
 * entrega borraría. Esos quedan por encima del límite hasta que su entrega
 * termine o venza (NOTIFICATION_PUSH_TTL_DAYS) y la siguiente poda los libera.
 * Corre en la transacción del envío, con la RLS de la empresa.
 */
export async function pruneInbox(
  client: PoolClient,
  tenantId: string,
  recipientId: string
): Promise<number> {
  const result = await client.query<{ removed: number }>(
    'SELECT prune_notifications_075($1, $2, $3) AS removed',
    [tenantId, recipientId, NOTIFICATION_HISTORY_LIMIT]
  );
  return Number(result.rows[0]?.removed ?? 0);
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
