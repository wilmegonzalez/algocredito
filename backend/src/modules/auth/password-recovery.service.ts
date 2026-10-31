import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordPolicyMessage,
  type PasswordPolicy
} from '../../core/security/password-policy.js';
import { sendPlatformMail, type PlatformMailResult } from '../../shared/platform-mail.js';
import { minutesUntil, recoveryRequestMail } from './password-recovery-mail.js';

/**
 * Recuperación de contraseña de la identidad global (users), schema178.
 *
 * El token tiene 256 bits, se entrega solo por correo y en la base queda su
 * SHA-256. Un uso, expiración corta, invalidación de los anteriores. Nadie más
 * que su titular conoce o fija la contraseña nueva; no existen contraseñas
 * temporales. La consumición incrementa auth_version: todas las sesiones de
 * todas las empresas dejan de valer.
 */
export const RECOVERY_DEFAULT_MINUTES = 30;

export function recoveryTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function issueRecoveryToken(client: PoolClient, input: {
  userId: string;
  initiatedBy: 'SELF' | 'PLATFORM_ADMIN';
  adminUserId?: string | null;
  ip?: string | null;
  minutes?: number;
}): Promise<{ token: string; tokenId: string; expiresAt: string }> {
  const minutes = Math.min(Math.max(input.minutes ?? RECOVERY_DEFAULT_MINUTES, 10), 120);
  await client.query(`UPDATE password_recovery_tokens SET invalidated_at=now(),invalidated_reason='SUPERSEDED'
    WHERE user_id=$1 AND used_at IS NULL AND invalidated_at IS NULL`, [input.userId]);
  const token = randomBytes(32).toString('base64url');
  const row = (await client.query(`INSERT INTO password_recovery_tokens(user_id,token_hash,initiated_by,admin_user_id,expires_at,request_ip)
    VALUES($1,$2,$3,$4,now()+make_interval(mins=>$5::int),NULLIF($6,'')::inet) RETURNING id,expires_at`,
    [input.userId, recoveryTokenHash(token), input.initiatedBy, input.adminUserId ?? null, minutes,
      (input.ip ?? '').replace(/^::ffff:/, '')])).rows[0];
  return { token, tokenId: row.id, expiresAt: new Date(row.expires_at).toISOString() };
}

export function recoveryLink(webUrl: string, token: string): string {
  const base = webUrl.split(',')[0]!.trim().replace(/\/+$/, '');
  return `${base}/recuperar-contrasena#token=${token}`;
}

/** Envío posterior al COMMIT; registra solo el estado de entrega, nunca el token. */
export async function deliverRecoveryEmail(
  update: (statement: string, values: unknown[]) => Promise<unknown>,
  input: { tokenId: string; to: string; name: string; link: string; expiresAt: string; initiatedBy: 'SELF' | 'PLATFORM_ADMIN' }
): Promise<PlatformMailResult> {
  const result = await sendPlatformMail(recoveryRequestMail({
    to: input.to, name: input.name, link: input.link, initiatedBy: input.initiatedBy, minutes: minutesUntil(input.expiresAt)
  }));
  await update(`UPDATE password_recovery_tokens SET delivery_status=$2 WHERE id=$1 AND used_at IS NULL`, [input.tokenId, result]);
  return result;
}

/** Lo único que necesitan las lecturas: un cliente de transacción o el repositorio. */
type RecoveryReader = { query: (statement: string, values?: unknown[]) => Promise<{ rows: any[] }> };

/** Política más estricta entre las empresas activas del usuario (o la base). */
type MutablePolicy = { -readonly [K in keyof PasswordPolicy]: PasswordPolicy[K] extends number ? number : boolean };
export async function strictestPolicy(client: RecoveryReader, userId: string): Promise<PasswordPolicy> {
  const rows: MutablePolicy[] = (await client.query(`SELECT o.password_min_length AS "minimumLength",
      o.password_require_lowercase AS "requireLowercase",o.password_require_uppercase AS "requireUppercase",
      o.password_require_number AS "requireNumber",o.password_require_special AS "requireSpecial"
    FROM memberships m JOIN organizations o ON o.id=m.tenant_id WHERE m.user_id=$1 AND m.is_active AND o.is_active`, [userId])).rows;
  return rows.reduce<MutablePolicy>((policy, row) => ({
    minimumLength: Math.max(policy.minimumLength, row.minimumLength ?? 0),
    requireLowercase: policy.requireLowercase || row.requireLowercase,
    requireUppercase: policy.requireUppercase || row.requireUppercase,
    requireNumber: policy.requireNumber || row.requireNumber,
    requireSpecial: policy.requireSpecial || row.requireSpecial
  }), { ...DEFAULT_PASSWORD_POLICY }) as unknown as PasswordPolicy;
}

/** Titular vigente: cuenta activa y al menos una empresa activa. */
const ACTIVE_HOLDER = `u.is_active AND EXISTS(SELECT 1 FROM memberships m JOIN organizations o ON o.id=m.tenant_id
  WHERE m.user_id=u.id AND m.is_active AND o.is_active)`;

export type RecoveryTokenProblem = 'INVALID_TOKEN' | 'EXPIRED_TOKEN' | 'USED_TOKEN';

/**
 * Estado de un enlace sin consumirlo. Distinguir vencido/usado solo informa a
 * quien ya posee el token (256 bits, no adivinable); una cuenta desactivada o
 * sin empresas activas se presenta como inválida para no revelar su estado.
 */
export async function inspectRecoveryToken(client: RecoveryReader, token: string): Promise<
  | { ok: true; expiresAt: string; policy: PasswordPolicy }
  | { ok: false; reason: RecoveryTokenProblem }> {
  const row = (await client.query(`SELECT t.user_id,t.expires_at,t.used_at,t.invalidated_at,(t.expires_at<=now()) AS expired,
      (${ACTIVE_HOLDER}) AS holder_active
    FROM password_recovery_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1`, [recoveryTokenHash(token)])).rows[0];
  if (!row || !row.holder_active || row.invalidated_at) return { ok: false, reason: 'INVALID_TOKEN' };
  if (row.used_at) return { ok: false, reason: 'USED_TOKEN' };
  if (row.expired) return { ok: false, reason: 'EXPIRED_TOKEN' };
  return { ok: true, expiresAt: new Date(row.expires_at).toISOString(), policy: await strictestPolicy(client, row.user_id) };
}

export type RecoveryCompletion =
  | { ok: true; userId: string; email: string; name: string; tenantIds: string[] }
  | { ok: false; reason: RecoveryTokenProblem | 'PASSWORD_POLICY'; message?: string };

/**
 * Consume el token y fija la contraseña elegida por su titular. El token se
 * bloquea FOR UPDATE: dos envíos simultáneos con el mismo enlace no pueden
 * consumirlo dos veces (el segundo, al reevaluar, ya lo ve usado).
 */
export async function consumeRecoveryToken(client: PoolClient, token: string, password: string): Promise<RecoveryCompletion> {
  const row = (await client.query(`SELECT t.id,t.user_id,u.email,u.name FROM password_recovery_tokens t
      JOIN users u ON u.id=t.user_id
    WHERE t.token_hash=$1 AND t.used_at IS NULL AND t.invalidated_at IS NULL AND t.expires_at>now() AND ${ACTIVE_HOLDER}
    FOR UPDATE OF t`,
    [recoveryTokenHash(token)])).rows[0];
  if (!row) {
    const state = await inspectRecoveryToken(client, token);
    return { ok: false, reason: state.ok ? 'INVALID_TOKEN' : state.reason };
  }
  const problem = passwordPolicyMessage(password, await strictestPolicy(client, row.user_id));
  if (problem) return { ok: false, reason: 'PASSWORD_POLICY', message: problem };
  const hash = await bcrypt.hash(password, 12);
  await client.query(`UPDATE users SET password_hash=$2,password_changed_at=now(),must_change_password=false,
      auth_version=auth_version+1,updated_at=now() WHERE id=$1`, [row.user_id, hash]);
  await client.query('UPDATE password_recovery_tokens SET used_at=now() WHERE id=$1', [row.id]);
  await client.query(`UPDATE password_recovery_tokens SET invalidated_at=now(),invalidated_reason='SUPERSEDED'
    WHERE user_id=$1 AND id<>$2 AND used_at IS NULL AND invalidated_at IS NULL`, [row.user_id, row.id]);
  const tenants = (await client.query(`SELECT DISTINCT tenant_id FROM memberships WHERE user_id=$1`, [row.user_id])).rows;
  return { ok: true, userId: row.user_id, email: row.email, name: row.name, tenantIds: tenants.map((item) => item.tenant_id) };
}
