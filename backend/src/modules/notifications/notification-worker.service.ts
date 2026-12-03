import { config, notificationReminderLookbackDays } from '../../core/config/environment.js';
import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import {
  NOTIFICATION_EVENT_CATALOG,
  REPORT_EXPORT_NOTICE,
  type NotificationAudience,
  type NotificationEventType
} from './notification-events.js';
import {
  InAppNotificationChannel,
  PushQueueNotificationChannel,
  type NotificationDelivery
} from './notification-channel.js';
import { FirebasePushTransport } from './firebase-push.transport.js';
import { decryptPushToken } from './push-token.crypto.js';
import { ensureNotificationSettings } from './notifications.repository.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import type { SmtpConfiguration, SmtpMessage } from '../../shared/smtp-client.js';
import {
  passwordResetEmail,
  securityEmailConfiguration,
  securityEmailError,
  sendSmtpMessage
} from '../email/email.service.js';
import { processClientCommunications } from '../communications/communications.worker.js';
import { ACCOUNT_DORMANCY_NOTICE_DAYS, accountActivityJoinSql } from '../accounts/account-dormancy.js';

const channels = [new InAppNotificationChannel(), new PushQueueNotificationChannel()];
const pushTransport = new FirebasePushTransport();
/** Lo que el worker necesita del proveedor push; las pruebas inyectan uno propio. */
export type PushTransport = Pick<FirebasePushTransport, 'enabled' | 'send'>;
/** Razón registrada al vencer una entrega push sin que FCM la aceptara. */
export const PUSH_DELIVERY_EXPIRED = 'DELIVERY_EXPIRED';
const defaults = new Map(
  NOTIFICATION_EVENT_CATALOG.map((item) => [
    item.eventType,
    item.defaultAudiences
  ])
);

async function assignedUserFor(
  client: PoolClient,
  event: NotificationDelivery
): Promise<string | null> {
  /*
   * El gestor es el de hoy, no el del momento de encolar: un recordatorio
   * encolado antes de una reasignación llega a quien lleva el préstamo ahora
   * (y el filtro del canal deja fuera a quien ya no lo ve).
   */
  const loanId = event.resource_type === 'loan'
    ? event.resource_id
    : typeof event.metadata?.loanId === 'string'
      ? event.metadata.loanId
      : null;
  if (loanId) {
    const loan = await client.query(
      `SELECT assigned_to FROM loans WHERE tenant_id = $1 AND id = $2`,
      [event.tenant_id, loanId]
    );
    return loan.rows[0]?.assigned_to ?? null;
  }
  if (event.resource_type === 'client' && event.resource_id) {
    const clientResult = await client.query(
      `SELECT assigned_to FROM clients WHERE tenant_id = $1 AND id = $2`,
      [event.tenant_id, event.resource_id]
    );
    return clientResult.rows[0]?.assigned_to ?? null;
  }
  if (event.resource_type === 'customer_account' && event.resource_id) {
    // El gestor del titular vigente de la cuenta, como en el alcance de cartera de Cuentas.
    const holder = await client.query(
      `SELECT holder_client.assigned_to
         FROM customer_account_parties holder
         JOIN clients holder_client ON holder_client.tenant_id = holder.tenant_id AND holder_client.id = holder.client_id
        WHERE holder.tenant_id = $1 AND holder.account_id = $2 AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL`,
      [event.tenant_id, event.resource_id]
    );
    return holder.rows[0]?.assigned_to ?? null;
  }
  return event.assigned_user_id ?? null;
}

/**
 * Avisos de inactividad de cuentas (2026-11-09). La clave lleva el día en que la cuenta queda (o quedó) inactiva:
 * si el titular opera, ese día cambia y el aviso encolado deja de aplicar; un aviso nuevo nace con la fecha nueva.
 */
const DORMANCY_AGGREGATE = 'customer_account_dormancy';

const DORMANCY_ALERT_STATE: Readonly<Record<string, string>> = {
  ACCOUNT_DORMANT: 'DORMANT', ACCOUNT_DORMANCY_SOON: 'APPROACHING'
};

async function dormancyNoticeStillApplies(client: PoolClient, event: NotificationDelivery): Promise<boolean> {
  const wantedState = DORMANCY_ALERT_STATE[String(event.metadata?.['alertCode'] ?? '')];
  const dormantOn = String(event.metadata?.['dueDate'] ?? '');
  if (!event.resource_id || !wantedState || !/^\d{4}-\d{2}-\d{2}$/.test(dormantOn)) return false;
  const result = await client.query<{ state: string; dormant_on: string | null }>(
    `SELECT activity.state, activity.dormant_on::text AS dormant_on
       FROM customer_accounts a
       JOIN account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
       ${accountActivityJoinSql('a', 'v')}
      WHERE a.tenant_id = $1 AND a.id = $2`,
    [event.tenant_id, event.resource_id]
  );
  const current = result.rows[0];
  return Boolean(current) && current!.state === wantedState && current!.dormant_on === dormantOn;
}

const REMINDER_EVENT_TYPES = new Set([
  'INSTALLMENT_DUE_SOON',
  'INSTALLMENT_OVERDUE',
  'PAYMENT_PROMISE_DUE',
  'COLLECTION_TASK_DUE'
]);

/**
 * Si el hecho que justifica un recordatorio sigue vigente al entregarlo.
 *
 * El planificador encola con el estado de ese momento; entre la cola y la
 * entrega puede llegar un pago, cumplirse una promesa o reprogramarse un
 * seguimiento. Se consulta la autoridad de cada dominio tal como está, sin
 * recalcular saldos:
 * - cuota: activa, no PAID, con saldo (total > pagado) y préstamo vivo; un
 *   pago parcial la deja vigente;
 * - promesa: sigue OPEN;
 * - seguimiento: la gestión conserva la fecha de seguimiento encolada (si se
 *   reprogramó, la fecha nueva genera su propio aviso).
 */
async function reminderStillApplies(
  client: PoolClient,
  event: NotificationDelivery
): Promise<boolean> {
  if (!event.aggregate_id) return false;
  if (event.event_type === 'INSTALLMENT_DUE_SOON' || event.event_type === 'INSTALLMENT_OVERDUE') {
    const result = await client.query(
      `SELECT 1
         FROM installments installment
         JOIN loans loan ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
        WHERE installment.tenant_id = $1 AND installment.id = $2
          AND installment.is_active = true
          AND installment.status <> 'PAID'
          AND installment.total_amount > installment.paid_amount
          AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})`,
      [event.tenant_id, event.aggregate_id]
    );
    return Boolean(result.rowCount);
  }
  if (event.event_type === 'PAYMENT_PROMISE_DUE') {
    const result = await client.query(
      `SELECT 1 FROM payment_promises WHERE tenant_id = $1 AND id = $2 AND status = 'OPEN'`,
      [event.tenant_id, event.aggregate_id]
    );
    return Boolean(result.rowCount);
  }
  if (event.event_type === 'COLLECTION_TASK_DUE') {
    const result = await client.query(
      `SELECT 1 FROM collection_actions
        WHERE tenant_id = $1 AND id = $2
          AND next_follow_up_date = ($3::jsonb ->> 'nextFollowUpDate')::date`,
      [event.tenant_id, event.aggregate_id, JSON.stringify(event.metadata ?? {})]
    );
    return Boolean(result.rowCount);
  }
  return true;
}

async function processTenantOutbox(tenantId: string): Promise<number> {
  return repository.withTenant(tenantId, async (client) => {
    // La empresa pudo desaparecer entre que se listó y le llegó el turno.
    // Sin esto, la primera escritura fallaba por llave foránea y el error se
    // repetía en cada vuelta del trabajo.
    if (!await tenantStillExists(client, tenantId)) return 0;
    await ensureNotificationSettings(client, tenantId);
    const eventResult = await client.query<NotificationDelivery>(
      `SELECT *
       FROM notification_outbox
       WHERE tenant_id = $1
         AND status IN ('PENDING', 'FAILED')
         AND available_at <= CURRENT_TIMESTAMP
         AND attempts < 8
         -- Los correos de seguridad se envían fuera de esta transacción
         -- (processSecurityEmails), nunca como aviso in-app.
         AND aggregate_type <> 'security_email'
       ORDER BY created_at, id
       LIMIT 30
       FOR UPDATE SKIP LOCKED`,
      [tenantId]
    );
    let processed = 0;
    for (const event of eventResult.rows) {
      /*
       * Cada evento en su propio punto de guardado. Un error de PostgreSQL deja
       * la transacción abortada: sin el savepoint, el `UPDATE ... FAILED` del
       * catch también fallaba, la empresa entera volvía atrás sin contar el
       * intento y el mismo evento defectuoso bloqueaba la cola en cada vuelta.
       */
      await client.query('SAVEPOINT notification_event');
      try {
        await client.query(
          `UPDATE notification_outbox
           SET status = 'PROCESSING', attempts = attempts + 1, last_error = NULL
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, event.id]
        );
        const stale = REMINDER_EVENT_TYPES.has(event.event_type)
          ? !await reminderStillApplies(client, event)
          : event.aggregate_type === DORMANCY_AGGREGATE && !await dormancyNoticeStillApplies(client, event);
        if (stale) {
          // Tratado y cerrado sin entregar: no es un fallo ni un envío. La
          // nota explica el resultado a quien revise la cola.
          await client.query(
            `UPDATE notification_outbox
             SET status = 'PROCESSED', processed_at = CURRENT_TIMESTAMP,
                 last_error = 'No entregado: recordatorio no vigente al entregar.'
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, event.id]
          );
          processed += 1;
          await client.query('RELEASE SAVEPOINT notification_event');
          continue;
        }
        const privateReport = event.event_type === 'OPERATIONAL_ALERT' && event.aggregate_type === REPORT_EXPORT_NOTICE;
        if (privateReport) {
          // Export acknowledgments go to one authenticated account's inbox.
          // Delivery never uses configurable institution audiences or push.
          if (event.affected_user_id) await channels[0]!.deliver(client, event, [{ type: 'AFFECTED_USER' }]);
        } else {
          const settingResult = await client.query(
            `SELECT enabled, audiences
             FROM notification_event_settings
             WHERE tenant_id = $1 AND event_type = $2`,
            [tenantId, event.event_type]
          );
          const setting = settingResult.rows[0];
          const enabled = setting?.enabled ?? true;
          const audiences = (setting?.audiences
            ?? defaults.get(event.event_type as NotificationEventType)
            ?? []) as NotificationAudience[];
          if (enabled) {
            event.assigned_user_id = await assignedUserFor(client, event);
            for (const channel of channels) {
              await channel.deliver(client, event, audiences);
            }
          }
        }
        await client.query(
          `UPDATE notification_outbox
           SET status = 'PROCESSED', processed_at = CURRENT_TIMESTAMP
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, event.id]
        );
        processed += 1;
        await client.query('RELEASE SAVEPOINT notification_event');
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Error desconocido';
        await client.query('ROLLBACK TO SAVEPOINT notification_event');
        // El intento cuenta aunque su trabajo se deshiciera: así el tope de
        // intentos y la espera creciente funcionan también ante errores SQL.
        await client.query(
          `UPDATE notification_outbox
           SET status = 'FAILED', attempts = attempts + 1,
               available_at = CURRENT_TIMESTAMP
                 + make_interval(secs => LEAST(300, (attempts + 1) * 10)),
               last_error = $3
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, event.id, message.slice(0, 500)]
        );
      }
    }
    return processed;
  });
}

/**
 * Si la empresa sigue existiendo dentro de esta transacción.
 *
 * `processNotificationOutbox` toma la lista de empresas de una vez y luego las
 * recorre una por una. Entre que se hizo esa lista y le llega el turno a una,
 * la empresa puede haber desaparecido —la borra un administrador, o la retira
 * una limpieza—. La primera escritura sobre ella era entonces
 * `ensureNotificationSettings`, que fallaba con:
 *
 *   insert or update on table "notification_event_settings" violates foreign
 *   key constraint "notification_event_settings_tenant_id_fkey"
 *
 * Y ese error, repetido en cada vuelta del trabajo, parecía un fallo del
 * módulo de notificaciones cuando lo único que pasaba es que la empresa ya no
 * está. No hay nada que notificar para quien no existe.
 *
 * La comprobación va **dentro** de la transacción de la empresa, no antes:
 * comprobarlo fuera dejaría la misma ventana que se quiere cerrar.
 */
async function tenantStillExists(
  client: PoolClient,
  tenantId: string
): Promise<boolean> {
  const result = await client.query(
    'SELECT 1 FROM organizations WHERE id = $1',
    [tenantId]
  );
  return result.rowCount === 1;
}

async function queueTenantScheduledEvents(
  client: PoolClient,
  tenantId: string
): Promise<void> {
  // La empresa pudo desaparecer entre que se listó y le llegó el turno.
  if (!await tenantStillExists(client, tenantId)) return;
  await ensureNotificationSettings(client, tenantId);
  const advanceResult = await client.query(
    `SELECT event_type, advance_days
     FROM notification_event_settings
     WHERE tenant_id = $1
       AND event_type = ANY($2::text[])`,
    [
      tenantId,
      [
        'INSTALLMENT_DUE_SOON',
        'PAYMENT_PROMISE_DUE',
        'COLLECTION_TASK_DUE'
      ]
    ]
  );
  const advanceDays = new Map<string, number>(
    advanceResult.rows.map((row) => [
      row.event_type,
      Number(row.advance_days)
    ])
  );
  const installmentAdvanceDays =
    advanceDays.get('INSTALLMENT_DUE_SOON') ?? 3;
  const promiseAdvanceDays =
    advanceDays.get('PAYMENT_PROMISE_DUE') ?? 1;
  const collectionAdvanceDays =
    advanceDays.get('COLLECTION_TASK_DUE') ?? 1;
  await client.query(
    `INSERT INTO notification_outbox (
       tenant_id, event_type, aggregate_type, aggregate_id,
       assigned_user_id, title, body, resource_type, resource_id,
       action_url, metadata, deduplication_key
     )
     SELECT installment.tenant_id,
            CASE
              WHEN installment.due_date < (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1)
                THEN 'INSTALLMENT_OVERDUE'
              ELSE 'INSTALLMENT_DUE_SOON'
            END,
            'installment', installment.id, loan.assigned_to,
            CASE
              WHEN installment.due_date < (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1)
                THEN 'Cuota vencida'
              ELSE 'Cuota próxima'
            END,
            CASE
              WHEN installment.due_date < (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1)
                THEN 'La cuota #' || installment.installment_number
                     || ' de ' || loan.loan_number || ' está vencida.'
              ELSE 'La cuota #' || installment.installment_number
                   || ' de ' || loan.loan_number || ' vence el '
                   || to_char(installment.due_date, 'DD/MM/YYYY') || '.'
            END,
            'loan', loan.id, '/cobranza?prestamo=' || loan.id::text,
            jsonb_build_object(
              'loanId', loan.id,
              'installmentId', installment.id,
              'dueDate', installment.due_date,
              'outstandingAmount', installment.total_amount - installment.paid_amount
            ),
            CASE
              WHEN installment.due_date < (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1)
                THEN 'installment-overdue:'
              ELSE 'installment-due-soon:'
            END || installment.id::text || ':' || installment.due_date::text
     FROM installments installment
     JOIN loans loan
       ON loan.tenant_id = installment.tenant_id
      AND loan.id = installment.loan_id
     WHERE installment.tenant_id = $1
       AND installment.is_active = true
       AND installment.status <> 'PAID'
       AND installment.total_amount > installment.paid_amount
       AND installment.due_date <= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) + $2::integer
       -- Cota inferior: sin ella esto recorría toda cuota impaga de la
       -- historia en cada ciclo. Lo anterior a la ventana ya generó su aviso
       -- —la clave de deduplicación lleva la fecha de vencimiento— así que
       -- mirarlo otra vez solo produce filas que ON CONFLICT descarta.
       AND installment.due_date >= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) - $3::integer
       AND loan.status::text IN (${LIVE_LOAN_STATUSES_SQL})
     ON CONFLICT (tenant_id, deduplication_key) DO NOTHING`,
    [tenantId, installmentAdvanceDays, notificationReminderLookbackDays()]
  );
  await client.query(
    `INSERT INTO notification_outbox (
       tenant_id, event_type, aggregate_type, aggregate_id,
       assigned_user_id, title, body, resource_type, resource_id,
       action_url, metadata, deduplication_key
     )
     SELECT promise.tenant_id, 'PAYMENT_PROMISE_DUE',
            'payment_promise', promise.id, loan.assigned_to,
            'Promesa de pago próxima',
            'La promesa de pago de ' || loan.currency || ' '
              || promise.promised_amount::text || ' vence el '
              || to_char(promise.promised_date, 'DD/MM/YYYY') || '.',
            'loan', loan.id, '/cobranza?prestamo=' || loan.id::text,
            jsonb_build_object(
              'loanId', loan.id, 'promiseId', promise.id,
              'promisedDate', promise.promised_date
            ),
            'payment-promise-due:' || promise.id::text
              || ':' || promise.promised_date::text
     FROM payment_promises promise
     JOIN loans loan
       ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
     WHERE promise.tenant_id = $1
       -- Una promesa vigente está OPEN (KEPT, BROKEN y CANCELED ya no avisan).
       AND promise.status = 'OPEN'
       AND promise.promised_date <= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) + $2::integer
       AND promise.promised_date >= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) - $3::integer
     ON CONFLICT (tenant_id, deduplication_key) DO NOTHING`,
    [tenantId, promiseAdvanceDays, notificationReminderLookbackDays()]
  );
  await client.query(
    `INSERT INTO notification_outbox (
       tenant_id, event_type, aggregate_type, aggregate_id,
       assigned_user_id, title, body, resource_type, resource_id,
       action_url, metadata, deduplication_key
     )
     SELECT action.tenant_id, 'COLLECTION_TASK_DUE',
            'collection_action', action.id, loan.assigned_to,
            'Seguimiento de cobranza',
            'La gestión de seguimiento de ' || loan.loan_number
              || ' corresponde al ' || to_char(action.next_follow_up_date, 'DD/MM/YYYY') || '.',
            'loan', loan.id, '/cobranza?prestamo=' || loan.id::text,
            jsonb_build_object(
              'loanId', loan.id, 'collectionActionId', action.id,
              'nextFollowUpDate', action.next_follow_up_date
            ),
            'collection-follow-up:' || action.id::text
              || ':' || action.next_follow_up_date::text
     FROM collection_actions action
     JOIN loans loan
       ON loan.tenant_id = action.tenant_id AND loan.id = action.loan_id
     WHERE action.tenant_id = $1
       AND action.next_follow_up_date IS NOT NULL
       AND action.next_follow_up_date
         <= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) + $2::integer
       AND action.next_follow_up_date >= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) - $3::integer
     ON CONFLICT (tenant_id, deduplication_key) DO NOTHING`,
    [tenantId, collectionAdvanceDays, notificationReminderLookbackDays()]
  );
  await queueAccountDormancyNotices(client, tenantId);
}

/**
 * Inactividad de cuentas: un aviso al personal 30 días antes y otro al quedar inactiva. Alerta operativa (sus
 * destinatarios se configuran como las demás) sobre la cuenta, con el alcance de Cuentas al entregar. Sin nombre del
 * titular ni saldos. Solo cuentas ACTIVE con días de inactividad en su versión de producto. La cota inferior es la
 * búsqueda hacia atrás de los recordatorios: lo más antiguo ya generó su aviso y la retención protege su clave.
 */
async function queueAccountDormancyNotices(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `INSERT INTO notification_outbox (
       tenant_id, event_type, aggregate_type, aggregate_id,
       assigned_user_id, title, body, resource_type, resource_id,
       action_url, metadata, deduplication_key
     )
     SELECT a.tenant_id, 'OPERATIONAL_ALERT', '${DORMANCY_AGGREGATE}', a.id, holder_client.assigned_to,
            CASE activity.state WHEN 'DORMANT' THEN 'Cuenta inactiva' ELSE 'Cuenta próxima a inactividad' END,
            'La cuenta ' || COALESCE(a.account_number, 'sin número') || ' no tiene operaciones del titular desde el '
              || to_char(activity.last_activity_on, 'DD/MM/YYYY')
              || CASE activity.state WHEN 'DORMANT' THEN ' y se considera inactiva desde el '
                   ELSE ' y se considerará inactiva el ' END
              || to_char(activity.dormant_on, 'DD/MM/YYYY') || '.',
            'customer_account', a.id, '/cuentas/' || a.id::text,
            jsonb_build_object('severity', 'INFO',
              'alertCode', CASE activity.state WHEN 'DORMANT' THEN 'ACCOUNT_DORMANT' ELSE 'ACCOUNT_DORMANCY_SOON' END,
              'dueDate', activity.dormant_on),
            CASE activity.state WHEN 'DORMANT' THEN 'account-dormant:' ELSE 'account-dormancy-soon:' END
              || a.id::text || ':' || activity.dormant_on::text
       FROM customer_accounts a
       JOIN account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
       LEFT JOIN customer_account_parties holder ON holder.tenant_id = a.tenant_id AND holder.account_id = a.id
        AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
       LEFT JOIN clients holder_client ON holder_client.tenant_id = holder.tenant_id AND holder_client.id = holder.client_id
       ${accountActivityJoinSql('a', 'v')}
      WHERE a.tenant_id = $1 AND a.status = 'ACTIVE' AND v.dormancy_days IS NOT NULL
        AND activity.state IN ('APPROACHING', 'DORMANT')
        AND activity.dormant_on <= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) + $3::integer
        AND activity.dormant_on >= (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date
               FROM organizations WHERE id = $1) - $2::integer
     ON CONFLICT (tenant_id, deduplication_key) DO NOTHING`,
    [tenantId, notificationReminderLookbackDays(), ACCOUNT_DORMANCY_NOTICE_DAYS]
  );
}

async function tenantIds(): Promise<string[]> {
  const result = await repository.query(
    `SELECT id FROM organizations WHERE is_active = true ORDER BY id`
  );
  return result.rows.map((row) => row.id);
}

export async function processNotificationOutbox(): Promise<number> {
  let total = 0;
  for (const tenantId of await tenantIds()) {
    // El cierre corta aquí: seguir pidiéndole empresas a un pool cerrado
    // llenaba el registro de errores que solo decían que ya cerró.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId, operation: 'outbox' });
    total += await processTenantOutbox(tenantId);
  }
  return total;
}

type ClaimedPush = {
  id: string;
  deviceId: string;
  tokenCiphertext: string;
  notificationId: string;
  eventType: string;
  title: string;
  actionUrl: string | null;
  resourceType: string | null;
  resourceId: string | null;
};

async function claimTenantPush(tenantId: string): Promise<ClaimedPush[]> {
  return repository.withTenant(tenantId, async (client) => {
    // Recupera reclamos abandonados si el proceso murió durante el envío.
    await client.query(
      `UPDATE notification_push_deliveries
       SET status = 'FAILED', available_at = CURRENT_TIMESTAMP,
           processing_started_at = NULL, last_error = 'Reclamo expirado'
       WHERE tenant_id = $1 AND status = 'PROCESSING'
         AND processing_started_at < CURRENT_TIMESTAMP - interval '5 minutes'`,
      [tenantId]
    );
    const result = await client.query<ClaimedPush>(
      `WITH candidates AS (
         SELECT delivery.id
         FROM notification_push_deliveries delivery
         JOIN mobile_push_devices device
           ON device.id = delivery.device_id
          AND device.tenant_id = delivery.tenant_id
         JOIN auth_sessions session
           ON session.id = device.auth_session_id
          AND session.tenant_id = device.tenant_id
         WHERE delivery.tenant_id = $1
           AND delivery.status IN ('PENDING', 'FAILED')
           AND delivery.available_at <= CURRENT_TIMESTAMP
           AND delivery.attempts < 8
           AND delivery.created_at >= CURRENT_TIMESTAMP - make_interval(days => $2)
           AND device.is_active = true
           AND session.revoked_at IS NULL
           AND session.expires_at > CURRENT_TIMESTAMP
           AND session.client_type = 'mobile'
         ORDER BY delivery.created_at
         LIMIT 30
         FOR UPDATE OF delivery SKIP LOCKED
       ), claimed AS (
         UPDATE notification_push_deliveries delivery
         SET status = 'PROCESSING', attempts = attempts + 1,
             processing_started_at = CURRENT_TIMESTAMP, last_error = NULL
         FROM candidates
         WHERE delivery.id = candidates.id
         RETURNING delivery.*
       )
       SELECT claimed.id, device.id AS "deviceId",
              device.token_ciphertext AS "tokenCiphertext",
              notification.id AS "notificationId",
              notification.event_type AS "eventType",
              notification.title,
              notification.action_url AS "actionUrl",
              notification.resource_type AS "resourceType",
              notification.resource_id::text AS "resourceId"
       FROM claimed
       JOIN mobile_push_devices device ON device.id = claimed.device_id
       JOIN notifications notification ON notification.id = claimed.notification_id`,
      [tenantId, config.NOTIFICATION_PUSH_TTL_DAYS]
    );
    return result.rows;
  });
}

async function finishPush(
  tenantId: string,
  item: ClaimedPush,
  result: Awaited<ReturnType<FirebasePushTransport['send']>>
): Promise<void> {
  await repository.withTenant(tenantId, async (client) => {
    if (result.sent) {
      await client.query(
        `UPDATE notification_push_deliveries
         SET status = 'SENT', sent_at = CURRENT_TIMESTAMP,
             processing_started_at = NULL, provider_message_id = $3
         WHERE tenant_id = $1 AND id = $2 AND status = 'PROCESSING'`,
        [tenantId, item.id, result.providerMessageId]
      );
      return;
    }
    // Un fallo transitorio ya fuera de vigencia no programa otro intento:
    // termina como vencida, con el intento que de verdad se hizo.
    await client.query(
      `UPDATE notification_push_deliveries
       SET status = CASE WHEN $3::text = 'FAILED'
                          AND created_at < CURRENT_TIMESTAMP - make_interval(days => $5)
                         THEN 'SKIPPED' ELSE $3::text END,
           available_at = CURRENT_TIMESTAMP
             + make_interval(secs => LEAST(300, attempts * 15)),
           processing_started_at = NULL,
           last_error = CASE WHEN $3::text = 'FAILED'
                              AND created_at < CURRENT_TIMESTAMP - make_interval(days => $5)
                             THEN $6 ELSE $4::text END
       WHERE tenant_id = $1 AND id = $2 AND status = 'PROCESSING'`,
      [tenantId, item.id, result.permanent ? 'SKIPPED' : 'FAILED', result.error,
        config.NOTIFICATION_PUSH_TTL_DAYS, PUSH_DELIVERY_EXPIRED]
    );
    if (result.permanent) {
      await client.query(
        `UPDATE mobile_push_devices SET is_active = false
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, item.deviceId]
      );
    }
  });
}

/**
 * Vence las entregas push no terminales con más de NOTIFICATION_PUSH_TTL_DAYS
 * desde su creación (auditoría 13.4): SKIPPED con DELIVERY_EXPIRED, sin tocar
 * intentos ni `sent_at`. Solo PENDING y FAILED reintentables: una entrega
 * PROCESSING es de un worker y se respeta su resultado; si el worker muere,
 * la recuperación del reclamo la deja FAILED y vence en la vuelta siguiente.
 * `SKIP LOCKED` evita esperar a quien la tenga bloqueada. El aviso de la
 * bandeja no se toca: vuelve a la poda ordinaria.
 */
async function expireTenantPushDeliveries(tenantId: string): Promise<number> {
  return repository.withTenant(tenantId, async (client) => (await client.query(
    `UPDATE notification_push_deliveries
        SET status = 'SKIPPED', processing_started_at = NULL, last_error = $3
      WHERE id IN (
        SELECT delivery.id FROM notification_push_deliveries delivery
         WHERE delivery.tenant_id = $1
           AND delivery.status IN ('PENDING', 'FAILED') AND delivery.attempts < 8
           AND delivery.created_at < CURRENT_TIMESTAMP - make_interval(days => $2)
         ORDER BY delivery.created_at
         LIMIT 500
         FOR UPDATE SKIP LOCKED)`,
    [tenantId, config.NOTIFICATION_PUSH_TTL_DAYS, PUSH_DELIVERY_EXPIRED]
  )).rowCount ?? 0);
}

export async function processPushDeliveries(transport: PushTransport = pushTransport): Promise<number> {
  let total = 0;
  let expired = 0;
  for (const tenantId of await tenantIds()) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId, operation: 'push' });
    // La vigencia se aplica también sin FCM configurado: sin ella, una
    // entrega que nunca se enviará protegería su aviso para siempre.
    expired += await expireTenantPushDeliveries(tenantId);
    if (!transport.enabled) continue;
    for (const item of await claimTenantPush(tenantId)) {
      let result: Awaited<ReturnType<FirebasePushTransport['send']>>;
      try {
        result = await transport.send({
          token: decryptPushToken(item.tokenCiphertext),
          notificationId: item.notificationId,
          eventType: item.eventType,
          title: item.title,
          actionUrl: item.actionUrl,
          resourceType: item.resourceType,
          resourceId: item.resourceId
        });
      } catch (error) {
        result = {
          sent: false,
          permanent: true,
          error: error instanceof Error ? error.message.slice(0, 300) : 'Token inválido'
        };
      }
      await finishPush(tenantId, item, result);
      total += 1;
    }
  }
  if (expired) {
    // Solo el conteo: cada entrega vence una sola vez.
    console.log(`Push: ${expired} entregas vencidas sin enviar (${PUSH_DELIVERY_EXPIRED}).`);
  }
  return total;
}

export async function queueScheduledNotifications(): Promise<void> {
  // ------------------------------------------------------------------------
  // Una empresa que falla no puede dejar sin notificaciones a las demás.
  //
  // Antes este bucle no capturaba nada: la primera empresa cuya consulta
  // agotaba `statement_timeout` abortaba la vuelta entera, y ninguna de las
  // siguientes generaba sus avisos. En el registro solo salía «No se pudieron
  // generar las notificaciones programadas» una vez, sin decir de quién, así
  // que parecía un fallo global cuando era una sola empresa con muchas cuotas
  // vencidas.
  //
  // Ahora cada empresa se aísla: la que falle se anota con su identificador y
  // el recorrido sigue. Al final se resume cuántas fallaron, porque un error
  // por empresa repetido cada ciclo se pierde entre el ruido.
  // ------------------------------------------------------------------------
  const fallidas: string[] = [];
  for (const tenantId of await tenantIds()) {
    // El cierre corta aquí: seguir pidiéndole conexiones a un pool cerrado
    // llenaba el registro de errores que solo decían que ya cerró.
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId, operation: 'schedule' });
    try {
      await repository.withTenant(tenantId, (client) =>
        queueTenantScheduledEvents(client, tenantId)
      );
    } catch (error) {
      if (isShutdownNoise(error)) break;
      // Si la base no responde, seguir con la siguiente empresa solo suma
      // esperas: se corta la pasada y el bucle vuelve más tarde.
      if (isDatabaseUnavailable(error)) throw error;
      fallidas.push(tenantId);
      console.error(
        `No se pudieron generar las notificaciones programadas de la empresa ${tenantId}.`,
        error
      );
    }
  }
  if (fallidas.length > 0) {
    console.error(
      `Notificaciones programadas: ${fallidas.length} empresa(s) fallaron `
      + 'en este ciclo. Las demás se generaron con normalidad.'
    );
  }
}

/**
 * Transporte de correo. En producción es SMTP; las pruebas lo sustituyen para
 * no enviar correo real.
 */
export interface SecurityEmailTransport {
  send(configuration: SmtpConfiguration, message: SmtpMessage): Promise<void>;
}

const smtpTransport: SecurityEmailTransport = {
  send: (configuration, message) => sendSmtpMessage(configuration, message)
};

/** Cuánto dura un reclamo antes de darse por abandonado (SMTP corta antes). */
const SECURITY_EMAIL_CLAIM_SECONDS = 300;

type ClaimedSecurityEmail = {
  id: string;
  affectedUserId: string | null;
  action: string | null;
};

/**
 * Correos de seguridad del outbox, después del COMMIT.
 *
 * La operación (por ejemplo, un restablecimiento de contraseña) guarda la
 * intención en `notification_outbox` (`aggregate_type = 'security_email'`)
 * dentro de su transacción. Aquí:
 * 1. se recuperan los reclamos abandonados (PROCESSING vencido → FAILED);
 * 2. se reclama en una transacción corta (PROCESSING, intento contado y plazo
 *    del reclamo en `available_at`), con `SKIP LOCKED`;
 * 3. se envía **fuera de toda transacción**;
 * 4. se cierra en otra transacción: PROCESSED (entregado al servidor SMTP) o
 *    FAILED con espera creciente, hasta 8 intentos.
 * Es «al menos una vez»: si el proceso cae entre el envío y el cierre, el
 * reclamo vence y el aviso puede repetirse. Nunca se pierde en silencio.
 * Que el servidor SMTP lo acepte no prueba que la persona lo leyó.
 */
export async function processSecurityEmails(
  transport: SecurityEmailTransport = smtpTransport
): Promise<number> {
  let sent = 0;
  for (const tenantId of await tenantIds()) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId, operation: 'security-email' });
    const claimed = await repository.withTenant(tenantId, async (client) => {
      await client.query(
        `UPDATE notification_outbox
            SET status = 'FAILED', last_error = 'Reclamo vencido'
          WHERE tenant_id = $1 AND aggregate_type = 'security_email'
            AND status = 'PROCESSING' AND available_at <= CURRENT_TIMESTAMP`,
        [tenantId]
      );
      const result = await client.query<ClaimedSecurityEmail>(
        `UPDATE notification_outbox AS outbox
            SET status = 'PROCESSING', attempts = outbox.attempts + 1, last_error = NULL,
                available_at = CURRENT_TIMESTAMP + make_interval(secs => $2)
          WHERE outbox.id IN (
            SELECT id FROM notification_outbox
             WHERE tenant_id = $1 AND aggregate_type = 'security_email'
               AND status IN ('PENDING', 'FAILED') AND attempts < 8
               AND available_at <= CURRENT_TIMESTAMP
             ORDER BY created_at, id
             LIMIT 20
             FOR UPDATE SKIP LOCKED)
          RETURNING outbox.id, outbox.affected_user_id AS "affectedUserId",
                    outbox.metadata ->> 'action' AS action`,
        [tenantId, SECURITY_EMAIL_CLAIM_SECONDS]
      );
      return result.rows;
    });
    for (const item of claimed) {
      const finish = (status: 'PROCESSED' | 'FAILED', note: string | null) =>
        repository.withTenant(tenantId, (client) => client.query(
          `UPDATE notification_outbox
              SET status = $3::text, last_error = $4,
                  processed_at = CASE WHEN $3::text = 'PROCESSED' THEN CURRENT_TIMESTAMP ELSE processed_at END,
                  available_at = CASE WHEN $3::text = 'FAILED'
                    THEN CURRENT_TIMESTAMP + make_interval(secs => LEAST(3600, attempts * 60))
                    ELSE available_at END
            WHERE tenant_id = $1 AND id = $2 AND status = 'PROCESSING'`,
          [tenantId, item.id, status, note]
        ));
      // Lectura en su propia transacción corta: destinatario vigente y
      // configuración. Nada de esto se mantiene abierto durante SMTP.
      const prepared = await repository.withTenant(tenantId, async (client) => {
        const recipient = await client.query<{ email: string; name: string }>(
          `SELECT user_account.email, user_account.name
             FROM memberships membership
             JOIN users user_account ON user_account.id = membership.user_id
            WHERE membership.tenant_id = $1 AND membership.user_id = $2
              AND membership.is_active = true AND user_account.is_active = true`,
          [tenantId, item.affectedUserId]
        );
        return {
          recipient: recipient.rows[0] ?? null,
          configuration: await securityEmailConfiguration(client, tenantId)
        };
      });
      if (item.action !== 'MEMBER_PASSWORD_RESET') {
        await finish('PROCESSED', 'No enviado: aviso de correo desconocido.');
        continue;
      }
      if (!prepared.configuration) {
        await finish('PROCESSED', 'No enviado: correo deshabilitado o sin configurar.');
        continue;
      }
      if (!prepared.recipient) {
        await finish('PROCESSED', 'No enviado: destinatario inactivo en esta empresa.');
        continue;
      }
      try {
        await transport.send(prepared.configuration, {
          to: prepared.recipient.email,
          ...passwordResetEmail(prepared.recipient.name)
        });
      } catch (error) {
        await finish('FAILED', securityEmailError(error).slice(0, 500));
        continue;
      }
      await finish('PROCESSED', null);
      sent += 1;
    }
  }
  return sent;
}

export function startNotificationWorkers(): () => Promise<void> {
  // Dos bucles, cada uno sin solaparse consigo mismo: el despacho del outbox
  // (y de las entregas push que genera) cada pocos segundos y la generación
  // de avisos programados cada cuarto de hora. Si coinciden, comparten el
  // pool como cualquier otro par de trabajos; el outbox reclama con
  // `SKIP LOCKED`, así que no se pisan.
  const dispatch = startWorkerLoop({
    name: 'notifications-dispatch',
    intervalMs: 5_000,
    run: async () => {
      await processNotificationOutbox();
      await processPushDeliveries();
      await processSecurityEmails();
      await processClientCommunications();
    }
  });
  const schedule = startWorkerLoop({
    name: 'notifications-schedule',
    intervalMs: 15 * 60_000,
    run: queueScheduledNotifications
  });
  return async () => {
    await Promise.all([dispatch.stop(), schedule.stop()]);
  };
}
