import type { PoolClient } from 'pg';
import { acquireClient } from './connection.js';

export const AUDIT_RETENTION_DAYS = 30;

const AUDIT_RETENTION_LOCK_ID = '74588464030001';

const AUTH_SESSION_RETENTION_DAYS = 30;

const AUTH_SESSION_RETENTION_LOCK_ID = '74588464030002';
const GEOLOCATION_RETENTION_LOCK_ID = '74588464030003';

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
        // 144: la auditoría de decisiones contables y fiscales se conserva al
        // menos 10 años (retención contable); solo se limpia la operativa.
        const result = await client.query(
          `DELETE FROM audit_logs
           WHERE tenant_id = $1
             AND created_at < CURRENT_TIMESTAMP - ($2::int * interval '1 day')
             AND NOT (action LIKE 'ACCOUNTING\\_%' OR action LIKE 'FISCAL\\_%' OR action LIKE 'LOAN\\_CHARGE\\_OFF\\_%'
                      OR entity_type LIKE 'accounting-%' OR entity_type LIKE 'fiscal-%')`,
          [organization.id, AUDIT_RETENTION_DAYS]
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
