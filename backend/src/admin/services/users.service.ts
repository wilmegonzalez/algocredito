import {platformMailAvailable} from '../../shared/platform-mail.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  deliverRecoveryEmail,
  issueRecoveryToken,
  recoveryLink
} from '../../modules/auth/password-recovery.service.js';
import type { AdminConfig } from '../config.js';
import { adminQuery, integrationQuery, integrationTx, adminWithTenant } from '../db.js';
import { AdminError, ctx, principal, writeAudit } from '../http.js';
import {prepareCommand,deliverCommand,lockAdminAuthority} from '../integration.js';
import {canonicalFingerprint} from '../crypto.js';
import {adminTx} from '../db.js';
import { assertIdentityStable, assertNotSelfTarget } from '../safeguards.js';
import { pageSchema } from './tenants.service.js';

export const userSearchSchema = pageSchema.extend({
  search: z.string().trim().max(140).default(''),
  tenantId: z.string().guid('Invalid uuid').optional(),
  state: z.enum(['ALL', 'LOCKED', 'INACTIVE', 'MFA_DISABLED']).default('ALL')
}).strict();

export const reasonBody = z.object({ reason: z.string().trim().min(10).max(1000) }).strict();
const uuid = z.string().guid('Invalid uuid');

/** Ventana anti toma de control: quien inicia una recuperación no tramita un reset de MFA del mismo usuario. */
export const TAKEOVER_WINDOW_HOURS = 72;

export async function searchUsers(input: z.infer<typeof userSearchSchema>) {
  const where = `($1='' OR strpos(lower(u.email),lower($1))>0 OR strpos(lower(u.name),lower($1))>0
      OR strpos(lower(u.username),lower($1))>0 OR u.id::text=$1)
    AND ($2::uuid IS NULL OR EXISTS(SELECT 1 FROM admin_integration_memberships_179() f WHERE f.user_id=u.id AND f.tenant_id=$2))
    AND ($3='ALL'
      OR ($3='INACTIVE' AND (NOT u.is_active OR NOT EXISTS(SELECT 1 FROM admin_integration_memberships_179() a WHERE a.user_id=u.id AND a.is_active)))
      OR ($3='LOCKED' AND EXISTS(SELECT 1 FROM admin_integration_memberships_179() l WHERE l.user_id=u.id AND l.mfa_locked_until>now()))
      OR ($3='MFA_DISABLED' AND EXISTS(SELECT 1 FROM admin_integration_memberships_179() d WHERE d.user_id=u.id AND d.is_active AND NOT d.mfa_enabled)))`;
  const values = [input.search, input.tenantId ?? null, input.state];
  const [page, total] = await Promise.all([
    integrationQuery(`SELECT u.id,u.name,u.email,u.username,u.is_active AS "isActive",u.created_at AS "createdAt",
        coalesce((SELECT jsonb_agg(jsonb_build_object('tenantId',o.id,'tenantName',o.name,'role',m.role::text,
          'isActive',m.is_active,'mfaEnabled',m.mfa_enabled,'mfaLocked',coalesce(m.mfa_locked_until>now(),false)) ORDER BY o.name)
          FROM admin_integration_memberships_179() m JOIN organizations o ON o.id=m.tenant_id WHERE m.user_id=u.id),'[]') AS memberships
      FROM users u WHERE ${where} ORDER BY u.created_at DESC,u.id DESC LIMIT $4 OFFSET $5`,
      [...values, input.limit, input.offset]),
    integrationQuery(`SELECT count(*)::int AS total FROM users u WHERE ${where}`, values)
  ]);
  return { items: page.rows, total: total.rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
}

async function membershipsOf(userId: string) {
  return (await integrationQuery(`SELECT m.id AS "membershipId",m.tenant_id AS "tenantId",o.name AS "tenantName",m.role::text AS role,
      m.is_active AS "isActive",m.mfa_enabled AS "mfaEnabled",m.mfa_enrollment_pending AS "mfaEnrollmentPending",
      m.mfa_failed_attempts AS "mfaFailedAttempts",m.mfa_locked_until AS "mfaLockedUntil",m.mfa_last_reset_at AS "mfaLastResetAt",
      o.is_active AS "tenantActive",o.platform_suspended_at AS "tenantSuspendedAt"
    FROM admin_integration_memberships_179() m JOIN organizations o ON o.id=m.tenant_id WHERE m.user_id=$1 ORDER BY o.name`, [userId])).rows;
}

export async function userDetail(idRaw: string) {
  const userId = uuid.parse(idRaw);
  const user = (await integrationQuery(`SELECT id,name,email,username,is_active AS "isActive",must_change_password AS "mustChangePassword",
      password_changed_at AS "passwordChangedAt",created_at AS "createdAt" FROM users WHERE id=$1`, [userId])).rows[0];
  if (!user) throw new AdminError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
  const memberships = await membershipsOf(userId);
  const sessions: unknown[] = [];
  const accessEvents: unknown[] = [];
  for (const membership of memberships.slice(0, 20)) {
    await adminWithTenant(membership.tenantId, async (client) => {
      sessions.push(...(await client.query(`SELECT id,tenant_id AS "tenantId",issued_at AS "issuedAt",last_seen_at AS "lastSeenAt",
          expires_at AS "expiresAt",revoked_at AS "revokedAt",revoked_reason AS "revokedReason",device_name AS "deviceName",
          client_type AS "clientType",auth_method AS "authMethod",host(ip_address) AS ip
        FROM auth_sessions WHERE tenant_id=$1 AND user_id=$2 ORDER BY issued_at DESC LIMIT 10`, [membership.tenantId, userId])).rows);
      accessEvents.push(...(await client.query(`SELECT action,created_at AS "createdAt",tenant_id AS "tenantId",host(ip_address) AS ip
        FROM audit_logs WHERE tenant_id=$1 AND user_id=$2
          AND action IN ('LOGIN_SUCCESS','LOGIN_FAILED','LOGOUT','MFA_RESET','MFA_FACTOR_REPLACED','MEMBER_PASSWORD_RESET',
            'PASSWORD_CHANGED','PASSWORD_RECOVERY_REQUESTED','PASSWORD_RECOVERY_COMPLETED','PASSKEY_LOGIN_SUCCESS')
        ORDER BY created_at DESC LIMIT 15`, [membership.tenantId, userId])).rows);
    }, { readOnlySnapshot: true });
  }
  const passkeys = (await integrationQuery(`SELECT id,name,created_at AS "createdAt",last_used_at AS "lastUsedAt",revoked_at AS "revokedAt",
      backup_eligible AS "synced" FROM user_passkeys WHERE user_id=$1 ORDER BY created_at DESC`, [userId])).rows;
  // Historial sin hash ni token.
  const recoveries = (await integrationQuery(`SELECT id,initiated_by AS "initiatedBy",admin_user_id AS "adminUserId",created_at AS "createdAt",
      expires_at AS "expiresAt",used_at AS "usedAt",invalidated_at AS "invalidatedAt",invalidated_reason AS "invalidatedReason",
      delivery_status AS "deliveryStatus" FROM password_recovery_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 20`, [userId])).rows;
  const requests = (await adminQuery(`SELECT id,request_type AS "type",status,requested_at AS "requestedAt"
    FROM platform_admin_requests WHERE target_user_id=$1 ORDER BY requested_at DESC LIMIT 20`, [userId])).rows;
  return {
    ...user, memberships, passkeys, recoveries, requests,
    sessions: (sessions as Array<{ issuedAt: string }>).sort((a, b) => String(b.issuedAt).localeCompare(String(a.issuedAt))),
    accessEvents: (accessEvents as Array<{ createdAt: string }>).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 30),
    lock: memberships.filter((m) => m.mfaLockedUntil && new Date(m.mfaLockedUntil).getTime() > Date.now())
      .map((m) => ({ tenantId: m.tenantId, cause: 'MFA_FAILED_ATTEMPTS', until: m.mfaLockedUntil })),
    inactiveCause: !user.isActive ? 'USER_DISABLED' : memberships.every((m) => !m.isActive) ? 'NO_ACTIVE_MEMBERSHIP' : null
  };
}

/** Revoca sesiones en todas las empresas. auth_version invalida también tokens ya emitidos. */
export async function revokeUserSessions(req: Request, idRaw: string, reason: string) {
  const userId = uuid.parse(idRaw);
  const memberships = await membershipsOf(userId);
  if (!memberships.length) throw new AdminError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
  const command=await prepareCommand(req,{key:`revoke-sessions:${ctx(req).requestId}`,operation:'USER_SESSIONS_REVOKED',fingerprint:canonicalFingerprint({userId,reason})});
  const revoked=await adminTx(async local=>{
   const roles=await lockAdminAuthority(local,req);
   const result=await deliverCommand(req,command,roles,{targetUserId:userId},async main=>({sessionsRevoked:await revokeEverywhere(userId,memberships.map(m=>m.tenantId),'PLATFORM_ADMIN_REVOKED',main)}));
   await writeAudit(req,{action:'USER_SESSIONS_REVOKED',outcome:'SUCCESS',targetType:'user',targetId:userId,reason,metadata:{sessionsRevoked:result.sessionsRevoked,tenants:memberships.length}},local);
   return result.sessionsRevoked;
  });
  return { userId, sessionsRevoked: revoked };
}

export async function revokeEverywhere(userId: string, tenantIds: string[], why: string, client?: PoolClient): Promise<number> {
  const bump = 'UPDATE users SET auth_version=auth_version+1 WHERE id=$1';
  if (client) await client.query(bump, [userId]); else await integrationQuery(bump, [userId]);
  let total = 0;
  for (const tenantId of [...new Set(tenantIds)]) {
    if(client){await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenantId]);total+=(await client.query(`UPDATE auth_sessions SET revoked_at=now(),revoked_reason=$3 WHERE tenant_id=$1 AND user_id=$2 AND revoked_at IS NULL`,[tenantId,userId,why])).rowCount??0;}
    else total+=await adminWithTenant(tenantId,async tenantClient=>(await tenantClient.query(`UPDATE auth_sessions SET revoked_at=now(),revoked_reason=$3 WHERE tenant_id=$1 AND user_id=$2 AND revoked_at IS NULL`,[tenantId,userId,why])).rowCount??0);
  }
  return total;
}

/**
 * Soporte inicia la recuperación: el correo va a la dirección registrada del
 * usuario y solo él elige la contraseña. El operador nunca ve el token.
 */
export async function initiatePasswordRecovery(req: Request, config: AdminConfig, idRaw: string, reason: string) {
  if (!platformMailAvailable()) throw new AdminError(503, 'PASSWORD_RECOVERY_UNAVAILABLE',
    'La recuperación por correo no está disponible. No se generó ningún enlace.');
  const userId = uuid.parse(idRaw);
  const admin = principal(req);
  await assertIdentityStable(userId, config.ADMIN_IDENTITY_CHANGE_COOLDOWN_HOURS);
  await prepareCommand(req,{key:`recovery:${ctx(req).requestId}`,operation:'USER_PASSWORD_RECOVERY',fingerprint:canonicalFingerprint({userId,reason})});
  const issued = await adminTx(async local=>{
   await lockAdminAuthority(local,req);
   const issued=await integrationTx(async (client) => {
    const user = (await client.query(`SELECT id,name,email,is_active FROM users WHERE id=$1 FOR UPDATE`, [userId])).rows[0];
    if (!user) throw new AdminError(404, 'USER_NOT_FOUND', 'Usuario no encontrado.');
    assertNotSelfTarget(req, user.email);
    if (!user.is_active) throw new AdminError(409, 'USER_INACTIVE', 'La cuenta está desactivada; no se puede recuperar.');
    const terminal=(await local.query(`SELECT id,updated_at FROM platform_admin_requests WHERE target_user_id=$1 AND request_type='USER_MFA_RESET' AND status IN ('EXECUTED','REJECTED','CANCELED')`,[userId])).rows;
    for(const row of terminal)await client.query('INSERT INTO admin_security_interlock_closures(request_id,closed_at) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.id,row.updated_at]);
    const conflict = await client.query(`SELECT 1 FROM admin_security_interlocks i LEFT JOIN admin_security_interlock_closures x ON x.request_id=i.request_id
        WHERE i.user_id=$1 AND i.admin_actor_id=$2 AND (x.request_id IS NULL OR x.closed_at>now()-make_interval(hours=>$3::int)) LIMIT 1`, [userId, admin.adminId, TAKEOVER_WINDOW_HOURS]);
    if (conflict.rowCount) {
      throw new AdminError(409, 'TAKEOVER_SEGREGATION', 'Participaste en un reset de MFA de este usuario: otra persona debe iniciar la recuperación.');
    }
    const recent = Number((await client.query(`SELECT count(*) FROM password_recovery_tokens WHERE user_id=$1
      AND created_at>now()-interval '1 hour'`, [userId])).rows[0].count);
    if (recent >= 3) throw new AdminError(429, 'RECOVERY_RATE_LIMITED', 'Ya se enviaron varias recuperaciones en la última hora.');
    const token = await issueRecoveryToken(client, { userId, initiatedBy: 'PLATFORM_ADMIN', adminUserId: admin.adminId,
      ip: ctx(req).ip, minutes: config.ADMIN_PASSWORD_RECOVERY_MINUTES });

    return { user, token };
  });
  await writeAudit(req,{action:'USER_PASSWORD_RECOVERY_INITIATED',outcome:'SUCCESS',targetType:'user',targetId:userId,reason,metadata:{tokenId:issued.token.tokenId,expiresAt:issued.token.expiresAt}},local);
   return issued;
  });
  const delivery = await deliverRecoveryEmail((statement, values) => integrationQuery(statement, values), {
    tokenId: issued.token.tokenId, to: issued.user.email, name: issued.user.name, expiresAt: issued.token.expiresAt,
    initiatedBy: 'PLATFORM_ADMIN', link: recoveryLink(config.ADMIN_PUBLIC_WEB_URL, issued.token.token)
  });
  return { userId, expiresAt: issued.token.expiresAt, delivery };
}
