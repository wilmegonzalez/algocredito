import type { Request } from 'express';
import { z } from 'zod';
import { platformMailMode } from '../../shared/platform-mail.js';
import type { AdminConfig } from '../config.js';
import { newOpaqueToken, sha256Hex } from '../crypto.js';
import { adminQuery, adminTx, adminWithTenant, integrationQuery, pool } from '../db.js';
import { AdminError, principal, writeAudit } from '../http.js';
import { ADMIN_ROLES, PERMISSIONS, REQUEST_POLICY } from '../rbac.js';
import { pageSchema } from './tenants.service.js';

const uuid = z.string().guid('Invalid uuid');

export async function dashboard() {
  const [counts, users, requests, admins, activity, links] = await Promise.all([
    integrationQuery('SELECT * FROM platform_admin_tenant_counts_178()'),
    integrationQuery(`SELECT (SELECT count(*)::int FROM users WHERE NOT is_active) AS "usersInactive",
        (SELECT count(DISTINCT user_id)::int FROM admin_integration_memberships_179() WHERE mfa_locked_until>now()) AS "usersMfaLocked",
        (SELECT count(*)::int FROM users) AS "usersTotal"`),
    adminQuery(`SELECT status,request_type AS type,count(*)::int AS count FROM platform_admin_requests
      WHERE status IN ('PENDING','IN_REVIEW','NEEDS_INFO','APPROVED') GROUP BY status,request_type`),
    adminQuery(`SELECT (SELECT count(*)::int FROM platform_admin_sessions WHERE stage='ACTIVE' AND revoked_at IS NULL
        AND idle_expires_at>now() AND absolute_expires_at>now()) AS "activeSessions",
      (SELECT count(*)::int FROM platform_admin_users WHERE status='ACTIVE') AS "activeAdmins",
      (SELECT count(*)::int FROM platform_admin_audit_log WHERE outcome='DENIED' AND created_at>now()-interval '24 hours') AS "denied24h"`),
    adminQuery(`SELECT l.action,l.outcome,l.target_type AS "targetType",l.target_id AS "targetId",l.created_at AS "createdAt",
        a.display_name AS "actorName" FROM platform_admin_audit_log l LEFT JOIN platform_admin_users a ON a.id=l.admin_user_id
      WHERE l.action NOT IN ('ADMIN_PERMISSION_DENIED') ORDER BY l.created_at DESC,l.id DESC LIMIT 12`),
    integrationQuery(`SELECT count(*)::int AS count FROM password_recovery_tokens WHERE created_at>now()-interval '24 hours'`)
  ]);
  const pendingMfaResets = requests.rows.filter((row) => row.type === 'USER_MFA_RESET').reduce((sum, row) => sum + row.count, 0);
  return {
    asOf: new Date().toISOString(),
    tenants: counts.rows[0],
    users: users.rows[0],
    requests: { open: requests.rows, pendingMfaResets },
    admin: admins.rows[0],
    passwordRecoveries24h: links.rows[0]?.count ?? 0,
    recentActivity: activity.rows,
    services: await platformStatus()
  };
}

export async function platformStatus() {
  const started = performance.now();
  let database: Record<string, unknown>;
  try {
    const row = (await adminQuery(`SELECT max(version)::int AS applied,current_user AS role,
        (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user) AS bypassrls FROM admin_schema_migrations`)).rows[0];
    if (!row) throw new Error('schema');
    database = { status: 'OK', appliedSchema: row.applied, expectedSchema: 1,
      schemaMatches: row.applied === 1, role: row.role, bypassRls: row.bypassrls,
      latencyMs: Math.round(performance.now() - started) };
  } catch {
    database = { status: 'UNAVAILABLE' };
  }
  let integration:Record<string,unknown>;
  try{const row=(await integrationQuery(`SELECT max(version)::int AS applied,current_user AS role FROM schema_migrations`)).rows[0];integration={status:'OK',appliedSchema:row?.applied,expectedSchema:179,schemaMatches:row?.applied===179,role:row?.role};}
  catch{integration={status:'UNAVAILABLE'};}
  return {
    database,
    integration,
    pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
    process: { uptimeSeconds: Math.round(process.uptime()), rssMiB: Math.round(process.memoryUsage().rss / 1048576), node: process.version },
    mail: platformMailMode(),
    // El panel no consulta el API público ni AlgoBack: su caída no depende de ellos ni los afecta.
    publicApi: 'NOT_PROBED_BY_DESIGN'
  };
}

export function settingsView(config: AdminConfig) {
  return {
    deploymentMode: config.ADMIN_DEPLOYMENT_MODE,
    bind: `${config.ADMIN_BIND_HOST}:${config.ADMIN_PORT}`,
    allowedCidrs: config.allowedCidrs.map((cidr) => cidr.text),
    trustedProxy: config.ADMIN_TRUSTED_PROXY ?? null,
    cookie: { name: config.cookieName, secure: config.cookieSecure, sameSite: 'Strict', httpOnly: true },
    session: { idleMinutes: config.ADMIN_SESSION_IDLE_MINUTES, absoluteHours: config.ADMIN_SESSION_ABSOLUTE_HOURS,
      reauthMinutes: config.ADMIN_REAUTH_MINUTES },
    loginLockout: { maxFailures: config.ADMIN_LOGIN_MAX_FAILURES, lockMinutes: config.ADMIN_LOGIN_LOCK_MINUTES },
    trials: { maxExtensionDays: config.ADMIN_TRIAL_MAX_EXTENSION_DAYS, maxGrants: config.ADMIN_TRIAL_MAX_GRANTS,
      authority: 'Prueba local de AlgoCrédito; los planes pagados son exclusivamente de AlgoBack.' },
    passwordRecoveryMinutes: config.ADMIN_PASSWORD_RECOVERY_MINUTES,
    mail: platformMailMode(),
    roles: ADMIN_ROLES,
    permissions: PERMISSIONS,
    requestPolicy: REQUEST_POLICY,
    editable: false,
    note: 'La configuración vive en el archivo de entorno del servicio; el panel no la modifica en caliente.'
  };
}

export const auditQuerySchema = pageSchema.extend({
  source: z.enum(['ADMIN', 'INTERNAL_PLATFORM']).default('ADMIN'),
  action: z.string().trim().max(80).regex(/^[A-Z0-9_]*$/).default(''),
  outcome: z.enum(['SUCCESS', 'DENIED', 'FAILURE']).optional(),
  actorId: z.string().guid('Invalid uuid').optional(),
  tenantId: z.string().guid('Invalid uuid').optional()
}).strict();

export async function auditLog(input: z.infer<typeof auditQuerySchema>) {
  const values = [input.action, input.outcome ?? null, input.actorId ?? null, input.tenantId ?? null];
  if (input.source === 'ADMIN') {
    const where = `($1='' OR l.action LIKE $1||'%') AND ($2::text IS NULL OR l.outcome=$2) AND ($3::uuid IS NULL OR l.admin_user_id=$3)
      AND ($4::uuid IS NULL OR l.subject_tenant_id=$4)`;
    const [rows, total] = await Promise.all([
      adminQuery(`SELECT l.id,l.action,l.outcome,l.target_type AS "targetType",l.target_id AS "targetId",l.subject_tenant_id AS "tenantId",
          l.reason,host(l.ip_address) AS ip,l.metadata,l.created_at AS "createdAt",a.display_name AS "actorName",a.email AS "actorEmail"
        FROM platform_admin_audit_log l LEFT JOIN platform_admin_users a ON a.id=l.admin_user_id
        WHERE ${where} ORDER BY l.created_at DESC,l.id DESC LIMIT $5 OFFSET $6`, [...values, input.limit, input.offset]),
      adminQuery(`SELECT count(*)::int AS total FROM platform_admin_audit_log l WHERE ${where}`, values)
    ]);
    return { items: rows.rows, total: total.rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
  }
  const where = `($1='' OR l.action LIKE $1||'%') AND ($2::text IS NULL OR l.outcome=$2) AND ($3::uuid IS NULL OR l.external_actor_id=$3)
    AND ($4::uuid IS NULL OR l.tenant_id=$4)`;
  const [rows, total] = await Promise.all([
    integrationQuery(`SELECT l.id,l.action,l.outcome,l.client_id AS "clientId",l.external_actor_id AS "actorId",l.tenant_id AS "tenantId",
        l.reason,l.created_at AS "createdAt" FROM admin_integration_audit_179() l WHERE ${where}
      ORDER BY l.created_at DESC LIMIT $5 OFFSET $6`, [...values, input.limit, input.offset]),
    integrationQuery(`SELECT count(*)::int AS total FROM admin_integration_audit_179() l WHERE ${where}`, values)
  ]);
  return { items: rows.rows, total: total.rows[0]?.total ?? 0, limit: input.limit, offset: input.offset };
}

/** Suscripción y plan: solo lectura de la proyección confirmada; AlgoBack es la autoridad. */
export async function subscriptionView(tenantIdRaw: string) {
  const tenantId = uuid.parse(tenantIdRaw);
  return adminWithTenant(tenantId, async (client) => {
    const subscription = (await client.query(`SELECT s.status::text AS status,s.billing_authority AS "billingAuthority",
        s.trial_ends_at AS "trialEndsAt",s.current_period_ends_at AS "currentPeriodEndsAt",s.billing_cycle AS "billingCycle",
        s.auto_renew AS "autoRenew",s.cancel_at_period_end AS "cancelAtPeriodEnd",p.code AS "localPlanCode",p.name AS "localPlanName"
      FROM subscriptions s LEFT JOIN plans p ON p.id=s.plan_id WHERE s.tenant_id=$1`, [tenantId])).rows[0] ?? null;
    const entitlement = (await client.query(`SELECT external_plan_code AS "planCode",plan_name AS "planName",external_status AS "externalStatus",
        price_monthly AS "priceMonthly",price_yearly AS "priceYearly",currency,max_users AS "maxUsers",max_active_loans AS "maxActiveLoans",
        max_clients AS "maxClients",max_branches AS "maxBranches",enabled_modules AS "enabledModules",confirmed_at AS "confirmedAt"
      FROM subscription_entitlement_snapshots WHERE tenant_id=$1 AND superseded_at IS NULL ORDER BY confirmed_at DESC LIMIT 1`, [tenantId])).rows[0] ?? null;
    return { tenantId, subscription, entitlement, authority: 'ALGOBACK',
      notice: 'Solo consulta. Altas pagadas, precios, cobros, facturas y cambios de plan se gestionan en AlgoBack.' };
  }, { readOnlySnapshot: true });
}

// --- Seguridad: administradores de la plataforma ---------------------------

export async function listAdmins() {
  return (await adminQuery(`SELECT u.id,u.email,u.display_name AS "displayName",u.status,u.created_via AS "createdVia",
      u.created_at AS "createdAt",u.last_login_at AS "lastLoginAt",(u.locked_until>now()) AS locked,
      coalesce((SELECT array_agg(g.role ORDER BY g.role) FROM platform_admin_role_grants g WHERE g.admin_user_id=u.id AND g.revoked_at IS NULL),'{}') AS roles,
      (SELECT count(*)::int FROM platform_admin_sessions s WHERE s.admin_user_id=u.id AND s.stage='ACTIVE' AND s.revoked_at IS NULL
        AND s.idle_expires_at>now()) AS "activeSessions"
    FROM platform_admin_users u ORDER BY u.created_at`)).rows;
}

export const createAdminSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  displayName: z.string().trim().min(2).max(120),
  roles: z.array(z.enum(ADMIN_ROLES)).min(1).max(5),
  reason: z.string().trim().min(10).max(500)
}).strict();

/** Alta con activación de un solo uso: el nuevo administrador fija su contraseña y su MFA. */
export async function createAdmin(req: Request, config: AdminConfig, input: z.infer<typeof createAdminSchema>) {
  const admin = principal(req);
  const token = newOpaqueToken();
  const created = await adminTx(async (client) => {
    const row = (await client.query(`INSERT INTO platform_admin_users(email,display_name,status,activation_token_hash,activation_expires_at,
        created_via,created_by) VALUES($1,$2,'PENDING_ACTIVATION',$3,now()+make_interval(hours=>$4::int),'ADMIN_PANEL',$5)
      ON CONFLICT DO NOTHING RETURNING id,activation_expires_at`, [input.email, input.displayName, sha256Hex(token),
      config.ADMIN_ACTIVATION_HOURS, admin.adminId])).rows[0];
    if (!row) throw new AdminError(409, 'ADMIN_EMAIL_EXISTS', 'Ya existe un administrador con ese correo.');
    for (const role of new Set(input.roles)) {
      await client.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_by,granted_via,grant_reason)
        VALUES($1,$2,$3,'ADMIN_PANEL',$4)`, [row.id, role, admin.adminId, input.reason]);
    }
    await writeAudit(req, { action: 'ADMIN_ACCOUNT_CREATED', outcome: 'SUCCESS', targetType: 'platform_admin', targetId: row.id,
      reason: input.reason, metadata: { roles: input.roles } }, client);
    return row;
  });
  return { id: created.id, activationToken: token, activationExpiresAt: created.activation_expires_at,
    activationPath: `/activar#token=${token}`,
    notice: 'Entrega el enlace por un canal seguro. Se muestra una sola vez; el panel solo guarda su huella.' };
}

export const roleChangeSchema = z.object({ role: z.enum(ADMIN_ROLES), reason: z.string().trim().min(10).max(500) }).strict();

export async function grantRole(req: Request, idRaw: string, input: z.infer<typeof roleChangeSchema>) {
  const admin = principal(req);
  const targetId = uuid.parse(idRaw);
  if (targetId === admin.adminId) throw new AdminError(409, 'ADMIN_SELF_ROLE_CHANGE', 'Nadie modifica sus propios roles.');
  await adminTx(async (client) => {
    const target = (await client.query(`SELECT status FROM platform_admin_users WHERE id=$1 FOR UPDATE`, [targetId])).rows[0];
    if (!target) throw new AdminError(404, 'ADMIN_NOT_FOUND', 'Administrador no encontrado.');
    const inserted = await client.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_by,granted_via,grant_reason)
      VALUES($1,$2,$3,'ADMIN_PANEL',$4) ON CONFLICT DO NOTHING RETURNING id`, [targetId, input.role, admin.adminId, input.reason]);
    if (!inserted.rowCount) throw new AdminError(409, 'ROLE_ALREADY_GRANTED', 'El rol ya está concedido.');
    // Cambiar privilegios invalida las sesiones del afectado.
    await client.query(`UPDATE platform_admin_users SET auth_version=auth_version+1,updated_at=now() WHERE id=$1`, [targetId]);
    await writeAudit(req, { action: 'ADMIN_ROLE_GRANTED', outcome: 'SUCCESS', targetType: 'platform_admin', targetId,
      reason: input.reason, metadata: { role: input.role } }, client);
  });
  return { id: targetId, role: input.role, granted: true };
}

export async function revokeRole(req: Request, idRaw: string, input: z.infer<typeof roleChangeSchema>) {
  const admin = principal(req);
  const targetId = uuid.parse(idRaw);
  if (targetId === admin.adminId) throw new AdminError(409, 'ADMIN_SELF_ROLE_CHANGE', 'Nadie modifica sus propios roles.');
  await adminTx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,178))', ['platform-admin-superadmins']);
    if (input.role === 'SUPERADMIN') {
      const remaining = Number((await client.query(`SELECT count(*) FROM platform_admin_role_grants g JOIN platform_admin_users u ON u.id=g.admin_user_id
        WHERE g.role='SUPERADMIN' AND g.revoked_at IS NULL AND u.status='ACTIVE' AND g.admin_user_id<>$1`, [targetId])).rows[0].count);
      if (remaining < 1) throw new AdminError(409, 'LAST_SUPERADMIN', 'Debe quedar al menos un superadministrador activo.');
    }
    const updated = await client.query(`UPDATE platform_admin_role_grants SET revoked_at=now(),revoked_by=$3,revoke_reason=$4
      WHERE admin_user_id=$1 AND role=$2 AND revoked_at IS NULL`, [targetId, input.role, admin.adminId, input.reason]);
    if (!updated.rowCount) throw new AdminError(409, 'ROLE_NOT_GRANTED', 'El rol no está concedido.');
    await client.query(`UPDATE platform_admin_users SET auth_version=auth_version+1,updated_at=now() WHERE id=$1`, [targetId]);
    await writeAudit(req, { action: 'ADMIN_ROLE_REVOKED', outcome: 'SUCCESS', targetType: 'platform_admin', targetId,
      reason: input.reason, metadata: { role: input.role } }, client);
  });
  return { id: targetId, role: input.role, revoked: true };
}

export const statusChangeSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']), reason: z.string().trim().min(10).max(500) }).strict();

export async function setAdminStatus(req: Request, idRaw: string, input: z.infer<typeof statusChangeSchema>) {
  const admin = principal(req);
  const targetId = uuid.parse(idRaw);
  if (targetId === admin.adminId) throw new AdminError(409, 'ADMIN_SELF_STATUS_CHANGE', 'Nadie cambia el estado de su propia cuenta.');
  await adminTx(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,178))', ['platform-admin-superadmins']);
    const target = (await client.query(`SELECT status,mfa_enabled_at FROM platform_admin_users WHERE id=$1 FOR UPDATE`, [targetId])).rows[0];
    if (!target) throw new AdminError(404, 'ADMIN_NOT_FOUND', 'Administrador no encontrado.');
    if (input.status === 'ACTIVE' && !target.mfa_enabled_at) throw new AdminError(409, 'ADMIN_NOT_ACTIVATED', 'La cuenta aún no completó su activación.');
    if (input.status === 'DISABLED') {
      const remaining = Number((await client.query(`SELECT count(*) FROM platform_admin_role_grants g JOIN platform_admin_users u ON u.id=g.admin_user_id
        WHERE g.role='SUPERADMIN' AND g.revoked_at IS NULL AND u.status='ACTIVE' AND u.id<>$1`, [targetId])).rows[0].count);
      if (remaining < 1) throw new AdminError(409, 'LAST_SUPERADMIN', 'Debe quedar al menos un superadministrador activo.');
    }
    await client.query(`UPDATE platform_admin_users SET status=$2,auth_version=auth_version+1,failed_attempts=0,locked_until=NULL,
      updated_at=now() WHERE id=$1`, [targetId, input.status]);
    await client.query(`UPDATE platform_admin_sessions SET revoked_at=now(),revoked_reason='ADMIN_STATUS_CHANGED'
      WHERE admin_user_id=$1 AND revoked_at IS NULL`, [targetId]);
    await writeAudit(req, { action: input.status === 'DISABLED' ? 'ADMIN_ACCOUNT_DISABLED' : 'ADMIN_ACCOUNT_ENABLED', outcome: 'SUCCESS',
      targetType: 'platform_admin', targetId, reason: input.reason }, client);
  });
  return { id: targetId, status: input.status };
}

export async function adminSessions() {
  return (await adminQuery(`SELECT s.id,s.admin_user_id AS "adminId",u.display_name AS "displayName",s.stage,s.created_at AS "createdAt",
      s.last_seen_at AS "lastSeenAt",s.idle_expires_at AS "idleExpiresAt",s.absolute_expires_at AS "absoluteExpiresAt",
      host(s.ip_address) AS ip,s.user_agent AS "userAgent"
    FROM platform_admin_sessions s JOIN platform_admin_users u ON u.id=s.admin_user_id
    WHERE s.revoked_at IS NULL AND s.idle_expires_at>now() AND s.absolute_expires_at>now() ORDER BY s.last_seen_at DESC LIMIT 200`)).rows;
}

export async function revokeAdminSession(req: Request, idRaw: string, reason: string) {
  const sessionId = uuid.parse(idRaw);
  const updated = await adminQuery(`UPDATE platform_admin_sessions SET revoked_at=now(),revoked_reason='REVOKED_BY_ADMIN'
    WHERE id=$1 AND revoked_at IS NULL RETURNING admin_user_id`, [sessionId]);
  if (!updated.rowCount) throw new AdminError(404, 'SESSION_NOT_FOUND', 'Sesión no encontrada o ya cerrada.');
  await writeAudit(req, { action: 'ADMIN_SESSION_REVOKED', outcome: 'SUCCESS', targetType: 'platform_admin_session', targetId: sessionId, reason });
  return { id: sessionId, revoked: true };
}
