import type { PoolClient } from 'pg';
import { acquireClient } from './connection.js';
import { config } from '../config/environment.js';
import { NOTIFICATION_HISTORY_LIMIT } from '../../modules/notifications/notification-channel.js';

/*
 * AUD-08.1: retención aprobada de la bitácora no contable, 24 meses. Vive en
 * la base (`audit_retention_months_147()`), que es quien purga; esta constante
 * acota la ventana de consulta al mismo período y una prueba exige que
 * coincidan. La auditoría contable, fiscal y de castigos se conserva 10 años.
 */
export const AUDIT_RETENTION_MONTHS = 24;

const AUDIT_RETENTION_LOCK_ID = '74588464030001';

const AUTH_SESSION_RETENTION_DAYS = 30;

const AUTH_SESSION_RETENTION_LOCK_ID = '74588464030002';
const GEOLOCATION_RETENTION_LOCK_ID = '74588464030003';
const NOTIFICATION_RETENTION_LOCK_ID = '74588464030004';
const NOTIFICATION_RETENTION_BATCH = 500;
const NOTIFICATION_RETENTION_MAX_BATCHES = 200;

/**
 * Suelta el cerrojo consultivo y devuelve el cliente al pool, pase lo que pase.
 *
 * Antes el `finally` hacía la consulta de desbloqueo y después `release()`.
 * Si la conexión ya estaba rota, la consulta lanzaba y el `release()` no se
 * ejecutaba: el cliente quedaba fuera del pool para siempre, una conexión
 * menos en cada fallo. Un cerrojo de sesión muere con la conexión, así que
 * cuando no se puede soltar tampoco hace falta; lo que sí hace falta es
 * devolver el cliente marcado para que el pool lo destruya.
 */
async function releaseWithLock(client: PoolClient, lockId: string | null): Promise<void> {
  let broken: Error | undefined;
  if (lockId !== null) {
    try {
      await client.query('SELECT pg_advisory_unlock($1::bigint)', [lockId]);
    } catch (error) {
      broken = error instanceof Error ? error : new Error('No se pudo soltar el cerrojo');
    }
  }
  client.release(broken);
}

export async function purgeExpiredAuditLogs(): Promise<number> {
  const client = await acquireClient();
  let lockAcquired = false;
  let deleted = 0;
  try {
    const lockResult = await client.query(
      `SELECT pg_try_advisory_lock($1::bigint) AS acquired`,
      [AUDIT_RETENTION_LOCK_ID]
    );
    lockAcquired = Boolean(lockResult.rows[0]?.acquired);
    if (!lockAcquired) return 0;

    const organizations = await client.query(
      `SELECT id FROM organizations ORDER BY id`
    );
    for (const organization of organizations.rows) {
      try {
        await client.query('BEGIN');
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true)`,
          [organization.id]
        );
        await client.query(
          `DELETE FROM dpop_proofs
           WHERE tenant_id = $1 AND expires_at < CURRENT_TIMESTAMP`,
          [organization.id]
        );
        await client.query(
          `DELETE FROM auth_refresh_tokens
           WHERE tenant_id = $1
             AND (
               expires_at < CURRENT_TIMESTAMP - ($2::int * interval '1 day')
               OR revoked_at < CURRENT_TIMESTAMP - ($2::int * interval '1 day')
             )`,
          [organization.id, AUTH_SESSION_RETENTION_DAYS]
        );
        // 147: el rol de la aplicación ya no borra la bitácora. La purga la
        // hace la función del dueño del esquema, con el plazo aprobado y sin
        // tocar la auditoría contable, fiscal ni de castigos (10 años, 144).
        const result = await client.query(
          'SELECT audit_purge_expired_147($1) AS deleted',
          [organization.id]
        );
        deleted += Number(result.rows[0]?.deleted ?? 0);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return deleted;
  } finally {
    await releaseWithLock(client, lockAcquired ? AUDIT_RETENTION_LOCK_ID : null);
  }
}

export async function purgeExpiredAuthSessions(): Promise<number> {
  const client = await acquireClient();
  let lockAcquired = false;
  let deleted = 0;
  try {
    const lockResult = await client.query(
      `SELECT pg_try_advisory_lock($1::bigint) AS acquired`,
      [AUTH_SESSION_RETENTION_LOCK_ID]
    );
    lockAcquired = Boolean(lockResult.rows[0]?.acquired);
    if (!lockAcquired) return 0;

    const organizations = await client.query(
      `SELECT id FROM organizations ORDER BY id`
    );
    for (const organization of organizations.rows) {
      await client.query('BEGIN');
      try {
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true)`,
          [organization.id]
        );
        const result = await client.query(
          `DELETE FROM auth_sessions
           WHERE tenant_id = $1
             AND (
               expires_at < CURRENT_TIMESTAMP - ($2::int * interval '1 day')
               OR revoked_at < CURRENT_TIMESTAMP - ($2::int * interval '1 day')
             )`,
          [organization.id, AUTH_SESSION_RETENTION_DAYS]
        );
        deleted += result.rowCount ?? 0;
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return deleted;
  } finally {
    await releaseWithLock(client, lockAcquired ? AUTH_SESSION_RETENTION_LOCK_ID : null);
  }
}

/**
 * Elimina ubicaciones cuya retención tenant ya venció. Antes de borrar una
 * versión antigua separa cualquier versión posterior para no usar CASCADE ni
 * eliminar silenciosamente una cadena vigente.
 */
export async function purgeExpiredGeolocationRecords(): Promise<number> {
  const client = await acquireClient();
  let lockAcquired = false;
  let deleted = 0;
  try {
    const lockResult = await client.query(
      `SELECT pg_try_advisory_lock($1::bigint) AS acquired`,
      [GEOLOCATION_RETENTION_LOCK_ID]
    );
    lockAcquired = Boolean(lockResult.rows[0]?.acquired);
    if (!lockAcquired) return 0;

    const organizations = await client.query(
      `SELECT id FROM organizations ORDER BY id`
    );
    for (const organization of organizations.rows) {
      await client.query('BEGIN');
      try {
        await client.query(
          `SELECT set_config('app.tenant_id', $1, true)`,
          [organization.id]
        );
        const settings = await client.query(
          `SELECT retention_days AS "retentionDays"
           FROM tenant_geolocation_settings
           WHERE tenant_id = $1`,
          [organization.id]
        );
        if (!settings.rowCount) {
          await client.query('COMMIT');
          continue;
        }
        const retentionDays = Number(settings.rows[0].retentionDays);
        const result = await client.query(
          `WITH expired AS MATERIALIZED (
             SELECT id
             FROM geolocation_records
             WHERE tenant_id = $1
               AND received_at <
                 CURRENT_TIMESTAMP - ($2::int * interval '1 day')
           ),
           detached AS (
             UPDATE geolocation_records AS newer
             SET supersedes_id = NULL, correction_reason = NULL
             WHERE newer.tenant_id = $1
               AND newer.supersedes_id IN (SELECT id FROM expired)
             RETURNING newer.id
           )
           DELETE FROM geolocation_records AS location
           WHERE location.tenant_id = $1
             AND location.id IN (SELECT id FROM expired)`,
          [organization.id, retentionDays]
        );
        const count = result.rowCount ?? 0;
        deleted += count;
        if (count > 0) {
          await client.query(
            `INSERT INTO audit_logs (
               tenant_id,user_id,action,entity_type,entity_id,metadata
             ) VALUES (
               $1,NULL,'GEOLOCATION_RETENTION_PURGED','organization',$1,
               jsonb_build_object(
                 'deletedRecordCount',$2::int,
                 'retentionDays',$3::int
               )
             )`,
            [organization.id, count, retentionDays]
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return deleted;
  } finally {
    await releaseWithLock(client, lockAcquired ? GEOLOCATION_RETENTION_LOCK_ID : null);
  }
}

/*
 * Retención de la entrega de notificaciones (auditorías 13.1, 13.2 y 13.3).
 *
 * Solo registros operacionales de entrega: `notification_outbox` y
 * `notification_push_deliveries`. Nunca auditoría, evidencia financiera, SoD,
 * cierres, recibos ni la bandeja (que se poda sola a 100 avisos por persona,
 * sin tocar avisos con entregas push recuperables).
 *
 * Dependencias reales (catálogo): la bandeja (`notifications.outbox_id`)
 * apunta al outbox y cada entrega push apunta a su aviso de la bandeja. Desde
 * la 150 la clave de la bandeja suelta el evento al purgarlo (SET NULL): el
 * aviso se conserva con su contenido y queda sin evento. Si la base aún tiene
 * la clave RESTRICT anterior, el evento con avisos se informa «bloqueado por
 * referencia» y no se intenta borrar (falla cerrado).
 *
 * Cada fila se clasifica en una sola categoría, con la misma expresión para
 * la simulación y para el borrado (lo simulado es lo que se borraría):
 * - RECENT: aún no vence. Reloj: procesado → `processed_at`; fallido
 *   definitivo (8 intentos) → el último intento (`available_at`, o la
 *   creación si es posterior); el resto → la creación.
 * - PROTECTED_BY_PROCESSING: PENDING o PROCESSING. Nunca se borra.
 * - PROTECTED_BY_RETRY: FAILED con intentos por delante. Nunca se borra.
 * - BLOCKED_BY_REFERENCE: solo con la clave RESTRICT anterior a la 150.
 * - PROTECTED_BY_DEDUPLICATION: recordatorio cuya clave lleva una fecha
 *   dentro del horizonte NOTIFICATION_REMINDER_DEDUP_DAYS (más un día por la
 *   zona horaria); el planificador nunca mira más atrás, así que borrarlo
 *   antes recrearía el aviso. Una clave de recordatorio sin fecha legible se
 *   conserva. Aplica también si el evento tiene avisos en la bandeja.
 * - DELETE_ELIGIBLE: el resto vencido. Solo esto se borra; si tiene avisos,
 *   la base los deja sin evento (`referencedByInbox`, `inboxLinksToDetach`).
 * Push: SENT a los NOTIFICATION_PUSH_RETENTION_DAYS de enviado; SKIPPED o
 * FAILED definitivo a los días de fallo desde su última actualización;
 * PENDING, PROCESSING y reintentables nunca.
 *
 * Lotes de 500 en transacciones cortas, con `SKIP LOCKED` (no espera al
 * worker ni a quien añade una referencia) y `lock_timeout`; un cerrojo
 * consultivo impide dos limpiezas a la vez; la empresa se fija en cada lote
 * (RLS). Un error en una empresa se cuenta y la limpieza sigue con la
 * siguiente. En simulación (`dryRun`, el modo por defecto) solo cuenta.
 */
export type NotificationRetentionCounts = {
  inspected: number;
  ageEligible: number;
  stateEligible: number;
  blockedByReference: number;
  protectedByDeduplication: number;
  protectedByRetry: number;
  protectedByProcessing: number;
  deleteEligible: number;
  /** Eliminables que todavía tienen avisos en la bandeja (se desacoplan). */
  referencedByInbox: number;
  deleted: number;
};

export type NotificationRetentionTenantSummary = {
  outbox: NotificationRetentionCounts;
  push: NotificationRetentionCounts;
  /** Avisos de la bandeja que el borrado dejaría con `outbox_id` nulo. */
  inboxLinksToDetach: number;
  /** Días del evento más antiguo retenido por la bandeja (solo con RESTRICT). */
  oldestBlockedByReferenceDays: number | null;
  /**
   * Avisos por encima del límite de la bandeja que la poda conserva porque
   * su entrega push sigue pendiente, en proceso o con reintentos.
   */
  inboxOverLimit: number;
  /** Atraso de entregas push (13.4): solo conteos y antigüedad. */
  pushBacklog: PushBacklog;
  /** El borrado alcanzó el tope por ejecución; queda trabajo para la siguiente. */
  capped: boolean;
  errors: number;
};

/**
 * Atraso de las entregas push, por empresa (auditoría 13.4).
 * - `pending`: no terminales (PENDING, PROCESSING o FAILED reintentable).
 * - `staleOver24h`: no terminales con más de 24 horas desde su creación.
 * - `oldestPendingHours`: antigüedad de la no terminal más vieja.
 * - `expired`: vencidas por vigencia (SKIPPED con DELIVERY_EXPIRED).
 * - `failedTerminal`: FAILED con los 8 intentos agotados.
 */
export type PushBacklog = {
  pending: number;
  processing: number;
  retryable: number;
  staleOver24h: number;
  oldestPendingHours: number | null;
  expired: number;
  failedTerminal: number;
};

function emptyBacklog(): PushBacklog {
  return { pending: 0, processing: 0, retryable: 0, staleOver24h: 0, oldestPendingHours: null, expired: 0, failedTerminal: 0 };
}

export type NotificationRetentionSummary = {
  skipped: boolean;
  dryRun: boolean;
  startedAt: string;
  durationMs: number;
  dedupHorizonDays: number;
  /** NOTIFICATION_LOOKBACK_DAYS supera el horizonte: el planificador se acota a él. */
  unsafeLookback: boolean;
  /** La clave de la bandeja suelta el evento al purgarlo (150). */
  inboxReferencesDetachable: boolean;
  outbox: NotificationRetentionCounts;
  push: NotificationRetentionCounts;
  inboxLinksToDetach: number;
  oldestBlockedByReferenceDays: number | null;
  inboxOverLimit: number;
  pushBacklog: PushBacklog;
  errors: number;
  byTenant: Record<string, NotificationRetentionTenantSummary>;
};

const TERMINAL_ATTEMPTS = 8;
const REMINDER_KEY_PATTERN = '^(installment-overdue|installment-due-soon|payment-promise-due|collection-follow-up|account-dormancy-soon|account-dormant):';

function emptyCounts(): NotificationRetentionCounts {
  return {
    inspected: 0, ageEligible: 0, stateEligible: 0, blockedByReference: 0,
    protectedByDeduplication: 0, protectedByRetry: 0, protectedByProcessing: 0,
    deleteEligible: 0, referencedByInbox: 0, deleted: 0
  };
}

const OUTBOX_REFERENCED_SQL = `EXISTS (SELECT 1 FROM notifications notification
                  WHERE notification.tenant_id = outbox.tenant_id AND notification.outbox_id = outbox.id)`;

/**
 * Categoría de un evento del outbox. $2 días de éxito, $3 de fallo, $4 fecha
 * mínima protegida. Con `detachable` la referencia de la bandeja no bloquea.
 */
function outboxCategorySql(detachable: boolean): string {
  return `CASE
    WHEN NOT (CASE
        WHEN outbox.status = 'PROCESSED'
          THEN COALESCE(outbox.processed_at, outbox.created_at) < CURRENT_TIMESTAMP - make_interval(days => $2)
        WHEN outbox.status = 'FAILED' AND outbox.attempts >= ${TERMINAL_ATTEMPTS}
          THEN GREATEST(outbox.created_at, outbox.available_at) < CURRENT_TIMESTAMP - make_interval(days => $3)
        ELSE outbox.created_at < CURRENT_TIMESTAMP - make_interval(days => $2)
      END) THEN 'RECENT'
    WHEN outbox.status IN ('PENDING', 'PROCESSING') THEN 'PROTECTED_BY_PROCESSING'
    WHEN outbox.status = 'FAILED' AND outbox.attempts < ${TERMINAL_ATTEMPTS} THEN 'PROTECTED_BY_RETRY'
    ${detachable ? '' : `WHEN ${OUTBOX_REFERENCED_SQL} THEN 'BLOCKED_BY_REFERENCE'`}
    WHEN outbox.deduplication_key ~ '${REMINDER_KEY_PATTERN}'
     AND COALESCE(substring(outbox.deduplication_key from ':([0-9]{4}-[0-9]{2}-[0-9]{2})$') >= $4::text, true)
      THEN 'PROTECTED_BY_DEDUPLICATION'
    ELSE 'DELETE_ELIGIBLE'
  END`;
}

/** Categoría de una entrega push. $2 días de enviado, $3 de fallo. */
function pushCategorySql(): string {
  return `CASE
    WHEN NOT (CASE
        WHEN delivery.status = 'SENT'
          THEN COALESCE(delivery.sent_at, delivery.updated_at) < CURRENT_TIMESTAMP - make_interval(days => $2)
        WHEN delivery.status = 'SKIPPED' OR (delivery.status = 'FAILED' AND delivery.attempts >= ${TERMINAL_ATTEMPTS})
          THEN delivery.updated_at < CURRENT_TIMESTAMP - make_interval(days => $3)
        ELSE delivery.created_at < CURRENT_TIMESTAMP - make_interval(days => $2)
      END) THEN 'RECENT'
    WHEN delivery.status IN ('PENDING', 'PROCESSING') THEN 'PROTECTED_BY_PROCESSING'
    WHEN delivery.status = 'FAILED' AND delivery.attempts < ${TERMINAL_ATTEMPTS} THEN 'PROTECTED_BY_RETRY'
    ELSE 'DELETE_ELIGIBLE'
  END`;
}

const COUNTS_SQL = `COUNT(*)::int AS inspected,
  COUNT(*) FILTER (WHERE category <> 'RECENT')::int AS "ageEligible",
  COUNT(*) FILTER (WHERE category <> 'RECENT' AND terminal)::int AS "stateEligible",
  COUNT(*) FILTER (WHERE category = 'BLOCKED_BY_REFERENCE')::int AS "blockedByReference",
  COUNT(*) FILTER (WHERE category = 'PROTECTED_BY_DEDUPLICATION')::int AS "protectedByDeduplication",
  COUNT(*) FILTER (WHERE category = 'PROTECTED_BY_RETRY')::int AS "protectedByRetry",
  COUNT(*) FILTER (WHERE category = 'PROTECTED_BY_PROCESSING')::int AS "protectedByProcessing",
  COUNT(*) FILTER (WHERE category = 'DELETE_ELIGIBLE')::int AS "deleteEligible",
  COUNT(*) FILTER (WHERE category = 'DELETE_ELIGIBLE' AND links > 0)::int AS "referencedByInbox"`;

function addCounts(target: NotificationRetentionCounts, source: NotificationRetentionCounts): void {
  for (const key of Object.keys(target) as Array<keyof NotificationRetentionCounts>) {
    target[key] += source[key];
  }
}

export async function purgeExpiredNotificationDeliveries(
  options: { dryRun?: boolean; tenantIds?: string[] } = {}
): Promise<NotificationRetentionSummary> {
  const started = Date.now();
  const dryRun = options.dryRun ?? config.NOTIFICATION_RETENTION_MODE === 'DRY_RUN';
  const dedupHorizonDays = config.NOTIFICATION_REMINDER_DEDUP_DAYS;
  const summary: NotificationRetentionSummary = {
    skipped: false, dryRun, startedAt: new Date(started).toISOString(), durationMs: 0,
    dedupHorizonDays, unsafeLookback: config.NOTIFICATION_LOOKBACK_DAYS > dedupHorizonDays,
    inboxReferencesDetachable: false, outbox: emptyCounts(), push: emptyCounts(), inboxLinksToDetach: 0,
    oldestBlockedByReferenceDays: null, inboxOverLimit: 0, pushBacklog: emptyBacklog(), errors: 0, byTenant: {}
  };
  const client = await acquireClient();
  let lockAcquired = false;
  try {
    const lockResult = await client.query(
      `SELECT pg_try_advisory_lock($1::bigint) AS acquired`,
      [NOTIFICATION_RETENTION_LOCK_ID]
    );
    lockAcquired = Boolean(lockResult.rows[0]?.acquired);
    if (!lockAcquired) return { ...summary, skipped: true };
    // La semántica la decide el catálogo, no una suposición: solo con la
    // clave SET NULL (150) se borra un evento que la bandeja referencia.
    const detachable = (await client.query(
      `SELECT EXISTS (SELECT 1 FROM pg_constraint
                       WHERE conrelid = 'public.notifications'::regclass
                         AND confrelid = 'public.notification_outbox'::regclass
                         AND contype = 'f' AND confdeltype = 'n') AS detachable`
    )).rows[0]?.detachable === true;
    summary.inboxReferencesDetachable = detachable;
    const successDays = config.NOTIFICATION_OUTBOX_RETENTION_DAYS;
    const pushDays = config.NOTIFICATION_PUSH_RETENTION_DAYS;
    const failedDays = config.NOTIFICATION_FAILED_RETENTION_DAYS;
    // La lista de empresas sale de la base, nunca de una petición; `tenantIds`
    // solo acota la ejecución (pruebas y mantenimiento dirigido).
    const organizations = options.tenantIds
      ? await client.query(`SELECT id FROM organizations WHERE id = ANY($1::uuid[]) ORDER BY id`, [options.tenantIds])
      : await client.query(`SELECT id FROM organizations ORDER BY id`);
    for (const organization of organizations.rows) {
      const tenantId: string = organization.id;
      const tenant: NotificationRetentionTenantSummary = {
        outbox: emptyCounts(), push: emptyCounts(), inboxLinksToDetach: 0, oldestBlockedByReferenceDays: null,
        inboxOverLimit: 0, pushBacklog: emptyBacklog(), capped: false, errors: 0
      };
      summary.byTenant[tenantId] = tenant;
      const inTenant = async <T>(work: () => Promise<T>): Promise<T> => {
        await client.query('BEGIN');
        try {
          await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
          await client.query(`SET LOCAL lock_timeout = '5s'`);
          const result = await work();
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      };
      try {
        const dedupFrom = await inTenant(async () => (await client.query(
          `SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date - $2::int - 1, 'YYYY-MM-DD') AS day
             FROM organizations WHERE id = $1`,
          [tenantId, dedupHorizonDays]
        )).rows[0]?.day as string | undefined);
        if (!dedupFrom) continue;
        const outboxParams = [tenantId, successDays, failedDays, dedupFrom];
        const pushParams = [tenantId, pushDays, failedDays];
        const outboxCounts = await inTenant(async () => (await client.query(
          `SELECT ${COUNTS_SQL},
                  COALESCE(sum(links) FILTER (WHERE category = 'DELETE_ELIGIBLE'), 0)::int AS "linksToDetach",
                  max(floor(extract(epoch FROM CURRENT_TIMESTAMP - COALESCE(processed_at, created_at)) / 86400))
                    FILTER (WHERE category = 'BLOCKED_BY_REFERENCE')::int AS "oldestBlocked"
             FROM (SELECT outbox.processed_at, outbox.created_at,
                          (outbox.status = 'PROCESSED'
                            OR (outbox.status = 'FAILED' AND outbox.attempts >= ${TERMINAL_ATTEMPTS})) AS terminal,
                          (SELECT count(*) FROM notifications notification
                            WHERE notification.tenant_id = outbox.tenant_id
                              AND notification.outbox_id = outbox.id) AS links,
                          ${outboxCategorySql(detachable)} AS category
                     FROM notification_outbox outbox WHERE outbox.tenant_id = $1) classified`,
          outboxParams
        )).rows[0]);
        const pushCounts = await inTenant(async () => (await client.query(
          `SELECT ${COUNTS_SQL}
             FROM (SELECT (delivery.status IN ('SENT', 'SKIPPED')
                            OR (delivery.status = 'FAILED' AND delivery.attempts >= ${TERMINAL_ATTEMPTS})) AS terminal,
                          0 AS links,
                          ${pushCategorySql()} AS category
                     FROM notification_push_deliveries delivery WHERE delivery.tenant_id = $1) classified`,
          pushParams
        )).rows[0]);
        // Desborde de la bandeja: avisos más allá del límite que la poda
        // conserva por una entrega push recuperable (RET-02).
        tenant.inboxOverLimit = await inTenant(async () => Number((await client.query(
          `SELECT count(*)::int AS over FROM (
             SELECT row_number() OVER (PARTITION BY recipient_user_id ORDER BY created_at DESC, id DESC) AS position
               FROM notifications WHERE tenant_id = $1) ranked
            WHERE position > $2`,
          [tenantId, NOTIFICATION_HISTORY_LIMIT]
        )).rows[0]?.over ?? 0));
        tenant.pushBacklog = await inTenant(async () => (await client.query(
          `SELECT count(*) FILTER (WHERE recoverable)::int AS pending,
                  count(*) FILTER (WHERE status = 'PROCESSING')::int AS processing,
                  count(*) FILTER (WHERE status = 'FAILED' AND attempts < ${TERMINAL_ATTEMPTS})::int AS retryable,
                  count(*) FILTER (WHERE recoverable AND created_at < CURRENT_TIMESTAMP - interval '24 hours')::int AS "staleOver24h",
                  floor(max(extract(epoch FROM CURRENT_TIMESTAMP - created_at)) FILTER (WHERE recoverable) / 3600)::int
                    AS "oldestPendingHours",
                  count(*) FILTER (WHERE status = 'SKIPPED' AND last_error = 'DELIVERY_EXPIRED')::int AS expired,
                  count(*) FILTER (WHERE status = 'FAILED' AND attempts >= ${TERMINAL_ATTEMPTS})::int AS "failedTerminal"
             FROM (SELECT status, attempts, created_at, last_error,
                          (status IN ('PENDING', 'PROCESSING')
                            OR (status = 'FAILED' AND attempts < ${TERMINAL_ATTEMPTS})) AS recoverable
                     FROM notification_push_deliveries WHERE tenant_id = $1) deliveries`,
          [tenantId]
        )).rows[0] as PushBacklog);
        tenant.inboxLinksToDetach = outboxCounts.linksToDetach;
        tenant.oldestBlockedByReferenceDays = outboxCounts.oldestBlocked ?? null;
        delete outboxCounts.linksToDetach;
        delete outboxCounts.oldestBlocked;
        Object.assign(tenant.outbox, outboxCounts);
        Object.assign(tenant.push, pushCounts);
        if (!dryRun) {
          const purge = async (sql: string, params: unknown[], counts: NotificationRetentionCounts) => {
            for (let batch = 0; batch < NOTIFICATION_RETENTION_MAX_BATCHES; batch += 1) {
              const deleted = await inTenant(async () => (await client.query(sql, params)).rowCount ?? 0);
              counts.deleted += deleted;
              if (deleted < NOTIFICATION_RETENTION_BATCH) return;
            }
            tenant.capped = true;
          };
          await purge(
            `DELETE FROM notification_push_deliveries
              WHERE id IN (SELECT delivery.id FROM notification_push_deliveries delivery
                            WHERE delivery.tenant_id = $1 AND (${pushCategorySql()}) = 'DELETE_ELIGIBLE'
                            ORDER BY delivery.created_at
                            LIMIT ${NOTIFICATION_RETENTION_BATCH} FOR UPDATE SKIP LOCKED)`,
            pushParams, tenant.push
          );
          // Lo protegido no entra en el lote: un primer grupo retenido no
          // detiene lo eliminable que viene detrás. Con la 150, la base deja
          // sin evento los avisos que lo referencian, en la misma sentencia.
          await purge(
            `DELETE FROM notification_outbox
              WHERE id IN (SELECT outbox.id FROM notification_outbox outbox
                            WHERE outbox.tenant_id = $1 AND (${outboxCategorySql(detachable)}) = 'DELETE_ELIGIBLE'
                            ORDER BY outbox.created_at
                            LIMIT ${NOTIFICATION_RETENTION_BATCH} FOR UPDATE SKIP LOCKED)`,
            outboxParams, tenant.outbox
          );
        }
      } catch (error) {
        // Una referencia que llegó entre la lectura y el borrado (FK) o un
        // cerrojo vencido revierten solo ese lote; la empresa se reintenta en
        // la próxima ejecución y las demás siguen.
        tenant.errors += 1;
        const code = (error as { code?: string } | null)?.code ?? 'desconocido';
        console.error(`Retención de notificaciones: la empresa ${tenantId} no se completó (código ${code}).`);
      }
      addCounts(summary.outbox, tenant.outbox);
      addCounts(summary.push, tenant.push);
      summary.inboxLinksToDetach += tenant.inboxLinksToDetach;
      summary.inboxOverLimit += tenant.inboxOverLimit;
      for (const key of ['pending', 'processing', 'retryable', 'staleOver24h', 'expired', 'failedTerminal'] as const) {
        summary.pushBacklog[key] += tenant.pushBacklog[key];
      }
      if (tenant.pushBacklog.oldestPendingHours !== null) {
        summary.pushBacklog.oldestPendingHours = Math.max(
          summary.pushBacklog.oldestPendingHours ?? 0, tenant.pushBacklog.oldestPendingHours
        );
      }
      summary.errors += tenant.errors;
      if (tenant.oldestBlockedByReferenceDays !== null) {
        summary.oldestBlockedByReferenceDays = Math.max(
          summary.oldestBlockedByReferenceDays ?? 0, tenant.oldestBlockedByReferenceDays
        );
      }
    }
    return summary;
  } finally {
    summary.durationMs = Date.now() - started;
    await releaseWithLock(client, lockAcquired ? NOTIFICATION_RETENTION_LOCK_ID : null);
  }
}

function countsText(counts: NotificationRetentionCounts): string {
  return `revisados ${counts.inspected}, vencidos ${counts.ageEligible}, en estado final ${counts.stateEligible}, `
    + `bloqueados por la bandeja ${counts.blockedByReference}, protegidos por deduplicación `
    + `${counts.protectedByDeduplication}, por reintento ${counts.protectedByRetry}, en proceso `
    + `${counts.protectedByProcessing}, eliminables ${counts.deleteEligible} (con aviso en la bandeja `
    + `${counts.referencedByInbox}), borrados ${counts.deleted}`;
}

/**
 * La retención de notificaciones dentro del mantenimiento diario. Registra
 * solo conteos e identificadores de empresa (sin datos personales, importes
 * ni contenido de avisos) y devuelve lo borrado.
 */
export async function runNotificationRetention(): Promise<number> {
  const summary = await purgeExpiredNotificationDeliveries();
  if (summary.skipped) return 0;
  if (summary.unsafeLookback) {
    console.warn(
      `Retención de notificaciones: NOTIFICATION_LOOKBACK_DAYS solicitado ${config.NOTIFICATION_LOOKBACK_DAYS} supera `
      + `el horizonte de deduplicación (${summary.dedupHorizonDays}); el planificador usa ${summary.dedupHorizonDays} días.`
    );
  }
  // Atraso push (13.4): una sola advertencia agregada por ejecución diaria,
  // con conteos por empresa. No crea avisos (sin recursión ni tormentas).
  if (summary.pushBacklog.staleOver24h) {
    const tenants = Object.entries(summary.byTenant)
      .filter(([, tenant]) => tenant.pushBacklog.staleOver24h)
      .map(([tenantId, tenant]) => `${tenantId}: ${tenant.pushBacklog.staleOver24h}`);
    console.warn(
      `Notificaciones push: ${summary.pushBacklog.staleOver24h} entregas sin terminar con más de 24 h `
      + `(la más antigua ${summary.pushBacklog.oldestPendingHours} h; reintentables ${summary.pushBacklog.retryable}, `
      + `en proceso ${summary.pushBacklog.processing}; vencidas ${summary.pushBacklog.expired}, fallos definitivos `
      + `${summary.pushBacklog.failedTerminal}). Por empresa: ${tenants.join(', ')}.`
    );
  }
  for (const [tenantId, tenant] of Object.entries(summary.byTenant)) {
    if (tenant.outbox.ageEligible || tenant.push.ageEligible || tenant.errors || tenant.inboxOverLimit) {
      console.log(
        `Retención de notificaciones, empresa ${tenantId}: outbox (${countsText(tenant.outbox)}); `
        + `push (${countsText(tenant.push)}); avisos a desacoplar ${tenant.inboxLinksToDetach}; `
        + `avisos sobre el límite por push recuperable ${tenant.inboxOverLimit}`
        + `${tenant.oldestBlockedByReferenceDays !== null ? `; evento retenido más antiguo ${tenant.oldestBlockedByReferenceDays} días` : ''}`
        + `${tenant.capped ? '; tope por ejecución alcanzado' : ''}${tenant.errors ? `; errores ${tenant.errors}` : ''}.`
      );
    }
  }
  console.log(
    `Retención de notificaciones (${summary.dryRun ? 'simulación, sin borrar' : 'borrado'}, `
    + `${summary.startedAt}, ${summary.durationMs} ms, horizonte ${summary.dedupHorizonDays} días, `
    + `${summary.inboxReferencesDetachable ? 'la bandeja suelta eventos purgados' : 'la bandeja retiene sus eventos'}): `
    + `outbox (${countsText(summary.outbox)}); push (${countsText(summary.push)}); avisos a desacoplar `
    + `${summary.inboxLinksToDetach}; sobre el límite ${summary.inboxOverLimit}; errores ${summary.errors}.`
  );
  return summary.dryRun ? 0 : summary.outbox.deleted + summary.push.deleted;
}
