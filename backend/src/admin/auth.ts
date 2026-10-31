import {adminFeatures} from './availability.js';
import bcrypt from 'bcryptjs';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { passwordInputSchema, passwordPolicyMessage, type PasswordPolicy } from '../core/security/password-policy.js';
import { generateTotpSecret, validateTotp } from '../modules/mfa/mfa-totp.service.js';
import type { AdminConfig } from './config.js';
import { newOpaqueToken, openSecret, sameSecret, sealSecret, sha256Hex } from './crypto.js';
import { adminQuery, adminTx } from './db.js';
import { AdminError, ctx, handler, principal, readCookie, writeAudit, type AdminPrincipal } from './http.js';
import { hasPermission, permissionsFor, type AdminPermission, type AdminRole } from './rbac.js';

/** Política de contraseña del panel: más estricta que la de las empresas. */
export const ADMIN_PASSWORD_POLICY = Object.freeze({
  minimumLength: 14, requireLowercase: true, requireUppercase: true, requireNumber: true, requireSpecial: true
});
// Comparación de tiempo constante cuando el correo no existe.
const DUMMY_HASH = '$2a$12$tj1OpfxnC3SsyyugQofLeu58/vkQoaT6lZSxSNwe9c0BFpeI8SpdO';

export function adminPasswordProblem(password: string): string | null {
  return passwordPolicyMessage(password, ADMIN_PASSWORD_POLICY as unknown as PasswordPolicy);
}

export async function hashAdminPassword(password: string): Promise<string> {
  const problem = adminPasswordProblem(password);
  if (problem) throw new AdminError(422, 'ADMIN_PASSWORD_POLICY', problem);
  return bcrypt.hash(password, 12);
}

export function totpUri(issuer: string, label: string, secret: string): string {
  const clean = (value: string) => encodeURIComponent(value.replace(/[:\r\n]/g, ' ').slice(0, 120));
  return `otpauth://totp/${clean(issuer)}:${clean(label)}?secret=${secret}&issuer=${clean(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** Secreto TOTP pendiente sellado: viaja al cliente durante la activación, nunca en claro. */
export function sealPendingTotp(config: AdminConfig, secret: string, subject: string): string {
  const sealed = sealSecret(config.mfaKey, JSON.stringify({ secret, subject, exp: Date.now() + 15 * 60_000 }));
  return [sealed.iv, sealed.authTag, sealed.ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function openPendingTotp(config: AdminConfig, blob: string, subject: string): string {
  const parts = blob.split('.');
  if (parts.length !== 3) throw new AdminError(400, 'ADMIN_ENROLLMENT_INVALID', 'La inscripción MFA no es válida.');
  let payload: { secret?: string; subject?: string; exp?: number };
  try {
    payload = JSON.parse(openSecret(config.mfaKey, {
      iv: Buffer.from(parts[0]!, 'base64url'), authTag: Buffer.from(parts[1]!, 'base64url'),
      ciphertext: Buffer.from(parts[2]!, 'base64url'), keyVersion: 1
    }));
  } catch {
    throw new AdminError(400, 'ADMIN_ENROLLMENT_INVALID', 'La inscripción MFA no es válida.');
  }
  if (payload.subject !== subject || !payload.secret || !payload.exp || payload.exp < Date.now()) {
    throw new AdminError(400, 'ADMIN_ENROLLMENT_EXPIRED', 'La inscripción MFA venció. Vuelve a empezar.');
  }
  return payload.secret;
}

interface AdminRow {
  id: string; email: string; display_name: string; status: string; password_hash: string | null;
  failed_attempts: number; locked_until: Date | null; auth_version: number;
  mfa_secret_ciphertext: Buffer | null; mfa_secret_iv: Buffer | null; mfa_secret_auth_tag: Buffer | null;
  mfa_key_version: number | null; mfa_last_counter: string | null;
}

async function verifyAdminTotp(config: AdminConfig, client: PoolClient, admin: AdminRow, code: string): Promise<boolean> {
  if (!admin.mfa_secret_ciphertext || !admin.mfa_secret_iv || !admin.mfa_secret_auth_tag) return false;
  let secret: string;
  try {
    secret = openSecret(config.mfaKey, { ciphertext: admin.mfa_secret_ciphertext, iv: admin.mfa_secret_iv,
      authTag: admin.mfa_secret_auth_tag, keyVersion: admin.mfa_key_version ?? 0 });
  } catch {
    return false;
  }
  const result = await validateTotp(secret, code);
  if (!result.valid || result.counter === null) return false;
  // Un código ya usado no vale dos veces (anti-replay por contador).
  if (admin.mfa_last_counter !== null && BigInt(result.counter) <= BigInt(admin.mfa_last_counter)) return false;
  const updated = await client.query(
    `UPDATE platform_admin_users SET mfa_last_counter=$2,updated_at=now()
     WHERE id=$1 AND (mfa_last_counter IS NULL OR mfa_last_counter<$2) RETURNING id`, [admin.id, result.counter]);
  return Boolean(updated.rowCount);
}

export function cookieOptions(config: AdminConfig, maxAgeMs?: number) {
  return { httpOnly: true, secure: config.cookieSecure, sameSite: 'strict' as const, path: '/',
    ...(maxAgeMs === undefined ? {} : { maxAge: maxAgeMs }) };
}

export async function loadRoles(client: Pick<PoolClient, 'query'>, adminId: string): Promise<AdminRole[]> {
  const result = await client.query(`SELECT role FROM platform_admin_role_grants WHERE admin_user_id=$1 AND revoked_at IS NULL ORDER BY role`, [adminId]);
  return result.rows.map((row) => row.role as AdminRole);
}

export async function profile(admin: { id: string; email: string; display_name: string }, roles: AdminRole[]) {
  return { id: admin.id, email: admin.email, displayName: admin.display_name, roles, permissions: permissionsFor(roles), features: await adminFeatures() };
}

/**
 * Autenticación de sesión: solo la cookie del panel. Un Bearer o DPoP de
 * empresa se rechaza explícitamente; nunca autoriza nada aquí.
 */
export function authenticate(config: AdminConfig): RequestHandler {
  return (req, _res, next) => {
    const run = async () => {
      if (req.headers.authorization || req.headers.dpop) {
        throw new AdminError(401, 'TENANT_CREDENTIALS_REJECTED', 'El panel no acepta credenciales de empresa.');
      }
      const token = readCookie(req, config.cookieName);
      if (!token) throw new AdminError(401, 'ADMIN_AUTH_REQUIRED', 'Inicia sesión en el panel.');
      const result = await adminQuery(
        `UPDATE platform_admin_sessions s SET last_seen_at=now(),
           idle_expires_at=LEAST(s.absolute_expires_at, now()+make_interval(mins=>$2::int))
         FROM platform_admin_users u
         WHERE s.created_at>=(SELECT sessions_valid_from FROM admin_database_identity) AND s.token_hash=$1 AND s.stage='ACTIVE' AND s.revoked_at IS NULL AND s.idle_expires_at>now()
           AND s.absolute_expires_at>now() AND u.id=s.admin_user_id AND u.status='ACTIVE' AND u.auth_version=s.auth_version
         RETURNING s.id,s.reauthenticated_at,u.id AS admin_id,u.email,u.display_name`,
        [sha256Hex(token), config.ADMIN_SESSION_IDLE_MINUTES]);
      const row = result.rows[0];
      if (!row) {
        // No se borra la cookie: puede pertenecer a un inicio de sesión que aún espera el código MFA.
        throw new AdminError(401, 'ADMIN_SESSION_EXPIRED', 'Tu sesión del panel terminó. Inicia sesión nuevamente.');
      }
      const roles = await loadRoles({ query: (s: string, v?: unknown[]) => adminQuery(s, v) } as Pick<PoolClient, 'query'>, row.admin_id);
      const context = ctx(req);
      context.sessionToken = token;
      context.principal = {
        adminId: row.admin_id, sessionId: row.id, email: row.email, displayName: row.display_name,
        roles, permissions: permissionsFor(roles), reauthenticatedAt: row.reauthenticated_at
      } satisfies AdminPrincipal;
    };
    run().then(() => next(), next);
  };
}

/** CSRF de doble envío: cabecera ligada a la sesión, comparada en tiempo constante. */
export function requireCsrf(): RequestHandler {
  return (req, _res, next) => {
    const run = async () => {
      if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
      const supplied = req.get('X-CSRF-Token') ?? '';
      const context = ctx(req);
      if (!context.principal || !/^[A-Za-z0-9_-]{43}$/.test(supplied)) {
        throw new AdminError(403, 'CSRF_REJECTED', 'Solicitud no autorizada por el panel.');
      }
      const row = (await adminQuery('SELECT csrf_token_hash FROM platform_admin_sessions WHERE id=$1', [context.principal.sessionId])).rows[0];
      if (!row || !sameSecret(row.csrf_token_hash, sha256Hex(supplied))) {
        throw new AdminError(403, 'CSRF_REJECTED', 'Solicitud no autorizada por el panel.');
      }
    };
    run().then(() => next(), next);
  };
}

export function requirePermission(permission: AdminPermission): RequestHandler {
  return (req, _res, next) => {
    const admin = principal(req);
    if (hasPermission(admin.roles, permission)) { next(); return; }
    writeAudit(req, { action: 'ADMIN_PERMISSION_DENIED', outcome: 'DENIED', metadata: { permission, path: req.path } })
      .catch(() => undefined)
      .finally(() => next(new AdminError(403, 'ADMIN_PERMISSION_DENIED', 'Tu rol no permite esta acción.')));
  };
}

export function requireRecentReauth(config: AdminConfig, req: Request): void {
  const admin = principal(req);
  const at = admin.reauthenticatedAt?.getTime() ?? 0;
  if (Date.now() - at > config.ADMIN_REAUTH_MINUTES * 60_000) {
    throw new AdminError(428, 'ADMIN_REAUTH_REQUIRED', 'Confirma tu identidad (contraseña y código MFA) para continuar.');
  }
}

const loginSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), password: passwordInputSchema }).strict();
const codeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
const reauthSchema = z.object({ password: passwordInputSchema, code: z.string().regex(/^\d{6}$/) }).strict();
const activationTokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const activationCompleteSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), password: passwordInputSchema,
  enrollment: z.string().min(40).max(600), code: z.string().regex(/^\d{6}$/)
}).strict();

async function issueSession(client: PoolClient, config: AdminConfig, req: Request, adminId: string, authVersion: number) {
  const token = newOpaqueToken();
  const csrf = newOpaqueToken();
  const session = await client.query(
    `INSERT INTO platform_admin_sessions(admin_user_id,token_hash,csrf_token_hash,stage,auth_version,idle_expires_at,
       absolute_expires_at,ip_address,user_agent)
     VALUES($1,$2,$3,'MFA_PENDING',$4,now()+make_interval(mins=>$5::int),now()+make_interval(mins=>$5::int),NULLIF($6,'')::inet,$7)
     RETURNING id`,
    [adminId, sha256Hex(token), sha256Hex(csrf), authVersion, config.ADMIN_MFA_PENDING_MINUTES,
      (ctx(req).ip ?? '').replace(/^::ffff:/, ''), ctx(req).userAgent?.slice(0, 300) ?? null]);
  return { token, sessionId: session.rows[0].id as string };
}

export function adminAuthRouter(config: AdminConfig, authLimiter: RequestHandler): Router {
  const router = Router();

  router.post('/auth/login', authLimiter, handler(async (req, res) => {
    const data = loginSchema.parse(req.body);
    const outcome = await adminTx(async (client) => {
      const admin = (await client.query<AdminRow>(
        `SELECT * FROM platform_admin_users WHERE email=$1 FOR UPDATE`, [data.email])).rows[0];
      const matches = await bcrypt.compare(data.password, admin?.password_hash ?? DUMMY_HASH);
      if (!admin || admin.status !== 'ACTIVE' || !admin.password_hash) {
        await writeAudit(req, { action: 'ADMIN_LOGIN', outcome: 'DENIED', adminId: admin?.id ?? null,
          reason: admin ? 'ACCOUNT_NOT_ACTIVE' : 'UNKNOWN_ACCOUNT' }, client);
        return { ok: false as const };
      }
      if (admin.locked_until && admin.locked_until.getTime() > Date.now()) {
        await writeAudit(req, { action: 'ADMIN_LOGIN', outcome: 'DENIED', adminId: admin.id, reason: 'ACCOUNT_LOCKED' }, client);
        return { ok: false as const };
      }
      if (!matches) {
        const failures = admin.failed_attempts + 1;
        const lock = failures >= config.ADMIN_LOGIN_MAX_FAILURES;
        await client.query(`UPDATE platform_admin_users SET failed_attempts=$2,
            locked_until=CASE WHEN $3 THEN now()+make_interval(mins=>$4::int) ELSE locked_until END,updated_at=now()
          WHERE id=$1`, [admin.id, lock ? 0 : failures, lock, config.ADMIN_LOGIN_LOCK_MINUTES]);
        await writeAudit(req, { action: lock ? 'ADMIN_ACCOUNT_LOCKED' : 'ADMIN_LOGIN', outcome: 'DENIED', adminId: admin.id,
          reason: 'INVALID_PASSWORD' }, client);
        return { ok: false as const };
      }
      const session = await issueSession(client, config, req, admin.id, admin.auth_version);
      await writeAudit(req, { action: 'ADMIN_LOGIN_PASSWORD_ACCEPTED', outcome: 'SUCCESS', adminId: admin.id,
        sessionId: session.sessionId }, client);
      return { ok: true as const, token: session.token };
    });
    if (!outcome.ok) {
      // Un único mensaje para correo inexistente, contraseña incorrecta, bloqueo o cuenta inactiva.
      throw new AdminError(401, 'ADMIN_LOGIN_FAILED', 'Credenciales inválidas o cuenta no disponible.');
    }
    res.cookie(config.cookieName, outcome.token, cookieOptions(config, config.ADMIN_MFA_PENDING_MINUTES * 60_000));
    return { stage: 'MFA_REQUIRED' };
  }));

  router.post('/auth/mfa', authLimiter, handler(async (req, res) => {
    const data = codeSchema.parse(req.body);
    const token = readCookie(req, config.cookieName);
    if (!token) throw new AdminError(401, 'ADMIN_AUTH_REQUIRED', 'Inicia sesión en el panel.');
    const result = await adminTx(async (client) => {
      const session = (await client.query(
        `SELECT s.id,s.admin_user_id,s.mfa_attempts,s.auth_version FROM platform_admin_sessions s
         WHERE s.created_at>=(SELECT sessions_valid_from FROM admin_database_identity) AND s.token_hash=$1 AND s.stage='MFA_PENDING' AND s.revoked_at IS NULL AND s.idle_expires_at>now() FOR UPDATE`,
        [sha256Hex(token)])).rows[0];
      if (!session) return { error: 'EXPIRED' as const };
      const admin = (await client.query<AdminRow>(`SELECT * FROM platform_admin_users WHERE id=$1 FOR UPDATE`,
        [session.admin_user_id])).rows[0];
      if (!admin || admin.status !== 'ACTIVE' || admin.auth_version !== session.auth_version) return { error: 'EXPIRED' as const };
      if (!await verifyAdminTotp(config, client, admin, data.code)) {
        const attempts = session.mfa_attempts + 1;
        await client.query(`UPDATE platform_admin_sessions SET mfa_attempts=$2,
            revoked_at=CASE WHEN $2>=5 THEN now() END,revoked_reason=CASE WHEN $2>=5 THEN 'MFA_ATTEMPTS' END WHERE id=$1`,
          [session.id, attempts]);
        if (attempts >= 5) {
          const failures = admin.failed_attempts + 1;
          await client.query(`UPDATE platform_admin_users SET failed_attempts=$2,
              locked_until=CASE WHEN $2>=$3 THEN now()+make_interval(mins=>$4::int) ELSE locked_until END WHERE id=$1`,
            [admin.id, failures, config.ADMIN_LOGIN_MAX_FAILURES, config.ADMIN_LOGIN_LOCK_MINUTES]);
        }
        await writeAudit(req, { action: 'ADMIN_MFA', outcome: 'DENIED', adminId: admin.id, sessionId: session.id,
          reason: attempts >= 5 ? 'MFA_ATTEMPTS_EXHAUSTED' : 'INVALID_CODE' }, client);
        return { error: 'INVALID' as const };
      }
      // Fijación de sesión: el token y el CSRF se rotan al completar el segundo factor.
      const fresh = newOpaqueToken();
      const csrf = newOpaqueToken();
      await client.query(`UPDATE platform_admin_sessions SET token_hash=$2,csrf_token_hash=$3,stage='ACTIVE',
          mfa_verified_at=now(),reauthenticated_at=now(),strong_auth_method='PASSWORD_TOTP',last_seen_at=now(),
          absolute_expires_at=now()+make_interval(hours=>$4::int),
          idle_expires_at=now()+make_interval(mins=>$5::int) WHERE id=$1`,
        [session.id, sha256Hex(fresh), sha256Hex(csrf), config.ADMIN_SESSION_ABSOLUTE_HOURS, config.ADMIN_SESSION_IDLE_MINUTES]);
      await client.query(`UPDATE platform_admin_users SET failed_attempts=0,locked_until=NULL,last_login_at=now(),updated_at=now()
        WHERE id=$1`, [admin.id]);
      await writeAudit(req, { action: 'ADMIN_LOGIN', outcome: 'SUCCESS', adminId: admin.id, sessionId: session.id }, client);
      return { token: fresh, csrf, admin: await profile(admin, await loadRoles(client, admin.id)) };
    });
    if ('error' in result) {
      if (result.error === 'EXPIRED') res.clearCookie(config.cookieName, cookieOptions(config));
      throw new AdminError(401, result.error === 'EXPIRED' ? 'ADMIN_SESSION_EXPIRED' : 'ADMIN_MFA_INVALID',
        result.error === 'EXPIRED' ? 'El inicio de sesión venció. Empieza de nuevo.' : 'Código MFA incorrecto.');
    }
    res.cookie(config.cookieName, result.token, cookieOptions(config, config.ADMIN_SESSION_ABSOLUTE_HOURS * 3_600_000));
    return { csrfToken: result.csrf, admin: result.admin };
  }));

  router.post('/auth/activation/inspect', authLimiter, handler(async (req) => {
    const data = activationTokenSchema.parse(req.body);
    const admin = (await adminQuery(`SELECT id,email,display_name FROM platform_admin_users
      WHERE activation_token_hash=$1 AND status='PENDING_ACTIVATION' AND activation_expires_at>now()`, [sha256Hex(data.token)])).rows[0];
    if (!admin) throw new AdminError(404, 'ADMIN_ACTIVATION_INVALID', 'El enlace de activación no es válido o venció.');
    const secret = await generateTotpSecret();
    return { email: admin.email, displayName: admin.display_name, totpSecret: secret,
      totpUri: totpUri(config.ADMIN_MFA_ISSUER, admin.email, secret), enrollment: sealPendingTotp(config, secret, admin.id) };
  }));

  router.post('/auth/activation/complete', authLimiter, handler(async (req) => {
    const data = activationCompleteSchema.parse(req.body);
    const passwordHash = await hashAdminPassword(data.password);
    await adminTx(async (client) => {
      const admin = (await client.query(`SELECT id FROM platform_admin_users WHERE activation_token_hash=$1
        AND status='PENDING_ACTIVATION' AND activation_expires_at>now() FOR UPDATE`, [sha256Hex(data.token)])).rows[0];
      if (!admin) throw new AdminError(404, 'ADMIN_ACTIVATION_INVALID', 'El enlace de activación no es válido o venció.');
      const secret = openPendingTotp(config, data.enrollment, admin.id);
      const check = await validateTotp(secret, data.code);
      if (!check.valid || check.counter === null) throw new AdminError(422, 'ADMIN_MFA_INVALID', 'El código MFA no coincide con la aplicación autenticadora.');
      const sealed = sealSecret(config.mfaKey, secret);
      await client.query(`UPDATE platform_admin_users SET status='ACTIVE',password_hash=$2,password_changed_at=now(),
          mfa_secret_ciphertext=$3,mfa_secret_iv=$4,mfa_secret_auth_tag=$5,mfa_key_version=$6,mfa_enabled_at=now(),
          mfa_last_counter=$7,activation_token_hash=NULL,activation_expires_at=NULL,auth_version=auth_version+1,updated_at=now()
        WHERE id=$1`, [admin.id, passwordHash, sealed.ciphertext, sealed.iv, sealed.authTag, sealed.keyVersion, check.counter]);
      await writeAudit(req, { action: 'ADMIN_ACCOUNT_ACTIVATED', outcome: 'SUCCESS', adminId: admin.id,
        targetType: 'platform_admin', targetId: admin.id }, client);
    });
    return { activated: true };
  }));

  router.post('/auth/logout', handler(async (req, res) => {
    const token = readCookie(req, config.cookieName);
    if (token) {
      // La cookie pertenece a la sesión; CSRF no aplica a cerrar la propia sesión.
      await adminQuery(`UPDATE platform_admin_sessions SET revoked_at=now(),revoked_reason='LOGOUT'
        WHERE token_hash=$1 AND revoked_at IS NULL`, [sha256Hex(token)]);
    }
    res.clearCookie(config.cookieName, cookieOptions(config));
    return undefined;
  }));

  return router;
}

/** Rutas que requieren sesión activa (montadas tras authenticate + CSRF). */
export function adminSessionRouter(config: AdminConfig, authLimiter: RequestHandler): Router {
  const router = Router();

  router.get('/auth/session', handler(async (req) => {
    const admin = principal(req);
    // El SPA conserva el CSRF solo en memoria; al recargar se emite otro para esta sesión.
    const csrf = newOpaqueToken();
    await adminQuery('UPDATE platform_admin_sessions SET csrf_token_hash=$2 WHERE id=$1', [admin.sessionId, sha256Hex(csrf)]);
    return { csrfToken: csrf, admin: { id: admin.adminId, email: admin.email, displayName: admin.displayName,
      roles: admin.roles, permissions: admin.permissions, features: await adminFeatures() },
      reauthenticatedAt: admin.reauthenticatedAt, reauthWindowMinutes: config.ADMIN_REAUTH_MINUTES,
      idleMinutes: config.ADMIN_SESSION_IDLE_MINUTES };
  }));

  router.post('/auth/reauth', authLimiter, handler(async (req) => {
    const data = reauthSchema.parse(req.body);
    const admin = principal(req);
    const ok = await adminTx(async (client) => {
      const row = (await client.query<AdminRow>('SELECT * FROM platform_admin_users WHERE id=$1 FOR UPDATE', [admin.adminId])).rows[0];
      const passwordOk = Boolean(row?.password_hash) && await bcrypt.compare(data.password, row!.password_hash!);
      const valid = Boolean(row) && passwordOk && await verifyAdminTotp(config, client, row!, data.code);
      if (valid) await client.query("UPDATE platform_admin_sessions SET reauthenticated_at=now(),strong_auth_method='PASSWORD_TOTP' WHERE id=$1", [admin.sessionId]);
      await writeAudit(req, { action: 'ADMIN_REAUTHENTICATION', outcome: valid ? 'SUCCESS' : 'DENIED' }, client);
      return valid;
    });
    if (!ok) throw new AdminError(401, 'ADMIN_REAUTH_FAILED', 'No pudimos confirmar tu identidad.');
    return { reauthenticatedAt: new Date().toISOString() };
  }));

  return router;
}
