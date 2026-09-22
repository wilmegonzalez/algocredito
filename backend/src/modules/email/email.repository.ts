import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const emailRepository = repository;

/**
 * Configuración SMTP de la empresa **sin la contraseña**. Es la forma que
 * viaja al frontend: el secreto nunca sale del backend.
 */
export async function settings(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT tenant_id AS "tenantId", host, port, secure,
            username, from_name AS "fromName", from_email AS "fromEmail",
            password_secret IS NOT NULL AS "hasPassword",
            last_test_at AS "lastTestAt", last_test_ok AS "lastTestOk",
            last_test_error AS "lastTestError",
            updated_at AS "updatedAt"
     FROM tenant_email_settings
     WHERE tenant_id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

/** Incluye el secreto cifrado; solo lo usa el servicio para enviar. */
export async function settingsWithSecret(client: PoolClient, tenantId: string) {
  const result = await client.query(
    `SELECT host, port, secure, username, password_secret AS "passwordSecret",
            from_name AS "fromName", from_email AS "fromEmail"
     FROM tenant_email_settings
     WHERE tenant_id = $1`,
    [tenantId]
  );
  return result.rows[0];
}

/** ¿La empresa habilitó el correo saliente? */
export async function emailEnabled(
  client: PoolClient,
  tenantId: string
): Promise<boolean> {
  const result = await client.query(
    'SELECT email_enabled FROM organizations WHERE id = $1',
    [tenantId]
  );
  return result.rows[0]?.email_enabled === true;
}

/**
 * Guardar la configuración invalida la última prueba: una casilla que
 * cambió de host o de credenciales no está probada hasta que se pruebe otra
 * vez. Sin contraseña nueva, se conserva la anterior.
 */
export async function saveSettings(
  client: PoolClient,
  input: {
    tenantId: string;
    host: string;
    port: number;
    secure: boolean;
    username: string | null;
    passwordSecret: string | null;
    fromName: string;
    fromEmail: string;
    actorId: string;
  }
) {
  const result = await client.query(
    `INSERT INTO tenant_email_settings (
       tenant_id, host, port, secure, username, password_secret,
       from_name, from_email, updated_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (tenant_id) DO UPDATE SET
       host = EXCLUDED.host,
       port = EXCLUDED.port,
       secure = EXCLUDED.secure,
       username = EXCLUDED.username,
       password_secret = COALESCE(
         EXCLUDED.password_secret, tenant_email_settings.password_secret
       ),
       from_name = EXCLUDED.from_name,
       from_email = EXCLUDED.from_email,
       updated_by = EXCLUDED.updated_by,
       updated_at = CURRENT_TIMESTAMP,
       last_test_at = NULL,
       last_test_ok = NULL,
       last_test_error = NULL
     RETURNING tenant_id AS "tenantId"`,
    [
      input.tenantId, input.host, input.port, input.secure, input.username,
      input.passwordSecret, input.fromName, input.fromEmail, input.actorId
    ]
  );
  return result.rows[0];
}

export async function recordTestResult(
  client: PoolClient,
  input: {
    tenantId: string;
    ok: boolean;
    error: string | null;
  }
) {
  await client.query(
    `UPDATE tenant_email_settings
     SET last_test_at = CURRENT_TIMESTAMP, last_test_ok = $2, last_test_error = $3
     WHERE tenant_id = $1`,
    [input.tenantId, input.ok, input.error]
  );
}
