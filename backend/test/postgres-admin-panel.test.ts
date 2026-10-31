import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

/**
 * AlgoCrédito Admin (schema178) contra PostgreSQL desechable con tres roles
 * reales: dueño (solo siembra), runtime público y rol técnico del panel. Nunca
 * usa backend/.env ni la base persistente: lo prepara
 * deployment/tests/admin-panel-local.test.sh.
 */
const enabled = process.env.RUN_ADMIN_POSTGRES_TESTS === '1';

/** RNC sintético con dígito verificador válido. */
function syntheticRnc(seed: number): string {
  const weights = [7, 9, 8, 6, 5, 4, 3, 2];
  for (let n = seed; ; n++) {
    const base = String(40000000 + (n % 9000000)).padStart(8, '0');
    const r = [...base].reduce((sum, d, i) => sum + Number(d) * weights[i]!, 0) % 11;
    const check = r === 0 ? 2 : r === 1 ? 1 : 11 - r;
    if (check < 10) return base + check;
  }
}

test('AlgoCrédito Admin sobre PostgreSQL desechable', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  // Solo habilitada: el entorno del panel rechaza los secretos del API público.
  await import('../src/admin/bootstrap-env.js');
  const { default: pg } = await import('pg');
  const OTPAuth = await import('otpauth');
  const { default: bcrypt } = await import('bcryptjs');
  const owner = new pg.Client({ connectionString: process.env.ADMIN_TEST_OWNER_URL });
  const adminOwner = new pg.Client({ connectionString: process.env.ADMIN_TEST_ADMIN_OWNER_URL });
  const runtime = new pg.Client({ connectionString: process.env.ADMIN_TEST_RUNTIME_URL });
  await owner.connect(); await adminOwner.connect(); await runtime.connect();
  const { loadAdminConfig } = await import('../src/admin/config.js');
  const { createAdminApp } = await import('../src/admin/app.js');
  const { sealSecret } = await import('../src/admin/crypto.js');
  const { closeDatabase } = await import('../src/core/database/connection.js');
  const {closeAdminDatabase}=await import('../src/admin/db.js');
  const { createDefaultTenantRoles } = await import('../src/core/security/permissions.js');
  const recovery = await import('../src/modules/auth/password-recovery.service.js');
  const config = loadAdminConfig();
  const server = createAdminApp(config).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const origin = config.ADMIN_PUBLIC_ORIGIN;
  t.after(async () => { server.close(); await closeDatabase();await closeAdminDatabase(); await owner.end(); await adminOwner.end(); await runtime.end(); });

  // --- Siembra: empresas, usuarios y administradores sintéticos -------------
  const asTenant = async (tenantId: string, sql: string, values: unknown[] = []) => {
    await owner.query("SELECT set_config('app.tenant_id',$1,false)", [tenantId]);
    return owner.query(sql, values);
  };
  async function seedTenant(label: string, opts: { trialDays?: number } = {}) {
    const tenantId = randomUUID(); const ownerId = randomUUID(); const memberId = randomUUID();
    const slug = `adm-${tenantId.slice(0, 8)}`;
    await owner.query("SELECT set_config('app.tenant_id',$1,false)", [tenantId]);
    await owner.query(`INSERT INTO organizations(id,name,slug,legal_name,tax_id_type,tax_id,entity_type,contact_email)
      VALUES($1,$2,$3,$2,'RNC',$5,'COMPANY',$4)`, [tenantId, label, slug, `${slug}@example.test`, syntheticRnc(Math.floor(Math.random() * 8_000_000))]);
    await createDefaultTenantRoles(owner as never, tenantId);
    for (const [id, name] of [[ownerId, 'Dueña'], [memberId, 'Cajero']] as const) {
      await owner.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,$5)`,
        [id, `${name} ${label}`, `${slug}-${id.slice(0, 4)}`, `${slug}-${id.slice(0, 4)}@example.test`, await bcrypt.hash('Old-Password-123!', 4)]);
    }
    await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'`, [tenantId, ownerId]);
    await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'VIEWER',id FROM roles WHERE tenant_id=$1 AND code='VIEWER'`, [tenantId, memberId]);
    const sub = (await owner.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at,billing_authority)
      SELECT $1,id,'TRIALING',now()+make_interval(days=>$2::int),'LOCAL_LEGACY' FROM plans WHERE code='TRIAL' RETURNING id`, [tenantId, opts.trialDays ?? 5])).rows[0];
    await owner.query(`INSERT INTO subscription_trial_periods(tenant_id,subscription_id,starts_at,ends_at,grant_type)
      VALUES($1,$2,now()-interval '1 day',now()+make_interval(days=>$3::int),'INITIAL_REGISTRATION')`, [tenantId, sub.id, opts.trialDays ?? 5]);
    return { tenantId, ownerId, memberId, slug };
  }
  const alpha = await seedTenant('Alpha Admin178');
  const beta = await seedTenant('Beta Admin178');
  // Factores existentes del miembro: TOTP habilitado, código de recuperación, sesión, passkey.
  await owner.query(`UPDATE memberships SET mfa_enabled=true,mfa_enabled_at=now(),mfa_secret_ciphertext='\\x01',mfa_secret_iv='\\x02',
      mfa_secret_auth_tag='\\x03',mfa_key_version=1,mfa_failed_attempts=5,mfa_locked_until=now()+interval '1 hour'
    WHERE tenant_id=$1 AND user_id=$2`, [alpha.tenantId, alpha.memberId]);
  const memberMembership = (await owner.query('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2', [alpha.tenantId, alpha.memberId])).rows[0].id;
  await asTenant(alpha.tenantId, `INSERT INTO mfa_recovery_codes(tenant_id,membership_id,code_hash) VALUES($1,$2,$3)`, [alpha.tenantId, memberMembership, 'x'.repeat(64)]);
  await asTenant(alpha.tenantId, `INSERT INTO auth_sessions(tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
      refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce)
    VALUES($1,$2,$3,1,now()+interval '1 hour','thumb-178','{"kty":"EC"}',gen_random_uuid(),repeat('a',64),now()+interval '1 day','nonce-178')`, [alpha.tenantId, memberMembership, alpha.memberId]);
  await owner.query(`INSERT INTO user_passkeys(user_id,rp_id,credential_id,public_key,backup_eligible,backup_state,name)
    VALUES($1,'localhost',$2,'\\x00',false,false,'Llave sintética')`, [alpha.memberId, randomUUID()]);

  const secrets = new Map<string, string>();
  async function seedAdmin(label: string, roles: string[]) {
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    const sealed = sealSecret(config.mfaKey, secret);
    const email = `${label}.${randomUUID().slice(0, 6)}@platform.test`;
    const id = (await adminOwner.query(`INSERT INTO platform_admin_users(email,display_name,status,password_hash,password_changed_at,
        mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via)
      VALUES($1,$2,'ACTIVE',$3,now(),$4,$5,$6,1,now(),'LOCAL_CLI') RETURNING id`,
      [email, `Admin ${label}`, await bcrypt.hash(ADMIN_PASSWORD, 4), sealed.ciphertext, sealed.iv, sealed.authTag])).rows[0].id as string;
    for (const role of roles) {
      await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,$2,'LOCAL_CLI','Fixture sintética 178')`, [id, role]);
    }
    secrets.set(id, secret);
    return { id, email };
  }
  const ADMIN_PASSWORD = 'Admin-Clave-Segura-178!';
  const superA = await seedAdmin('super-a', ['SUPERADMIN']);
  const superB = await seedAdmin('super-b', ['SUPERADMIN']);
  const security = await seedAdmin('security', ['SECURITY_ADMIN']);
  const security2 = await seedAdmin('security2', ['SECURITY_ADMIN']);
  const support = await seedAdmin('support', ['SUPPORT_OPERATOR']);
  const support2 = await seedAdmin('support2', ['SUPPORT_OPERATOR']);
  const commercial = await seedAdmin('commercial', ['COMMERCIAL_ADMIN']);
  const auditor = await seedAdmin('auditor', ['AUDITOR']);

  // TOTP: cada administrador puede consumir los pasos t y t+1 de la ventana.
  const used = new Map<string, number>();
  async function code(adminId: string): Promise<string> {
    let step = Math.floor(Date.now() / 30_000);
    // Anti-replay real: un administrador no reutiliza un paso; si agotó la ventana, se espera la siguiente.
    while ((used.get(adminId) ?? step - 1) + 1 > step + 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      step = Math.floor(Date.now() / 30_000);
    }
    const next = Math.max(step, (used.get(adminId) ?? step - 1) + 1);
    used.set(adminId, next);
    return new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secrets.get(adminId)!) }).generate({ timestamp: next * 30_000 + 1000 });
  }

  class Session {
    cookie = ''; csrf = '';
    constructor(readonly admin: { id: string; email: string }, readonly endpoint = base) {}
    async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
      const response = await fetch(`${this.endpoint}/admin-api${path}`, { method, redirect: 'manual', headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(this.cookie ? { cookie: this.cookie } : {}), ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}),
        origin, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) this.cookie = setCookie.split(';')[0]!;
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers, setCookie };
    }
    async login() {
      const first = await this.call('POST', '/auth/login', { email: this.admin.email, password: ADMIN_PASSWORD });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      const mfa = await this.call('POST', '/auth/mfa', { code: await code(this.admin.id) });
      assert.equal(mfa.status, 200, JSON.stringify(mfa.body));
      this.csrf = mfa.body.csrfToken;
      return mfa;
    }
    async reauth() {
      const response = await this.call('POST', '/auth/reauth', { password: ADMIN_PASSWORD, code: await code(this.admin.id) });
      assert.equal(response.status, 200, JSON.stringify(response.body));
    }
  }

  await t.test('login: error uniforme, bloqueo por intentos y MFA obligatorio con rotación de sesión', async () => {
    const anon = new Session(superB);
    const unknown = await anon.call('POST', '/auth/login', { email: 'nadie@platform.test', password: ADMIN_PASSWORD });
    const wrong = await anon.call('POST', '/auth/login', { email: superB.email, password: 'Incorrecta-Clave-1!' });
    assert.equal(unknown.status, 401); assert.equal(wrong.status, 401);
    assert.equal(unknown.body.message, wrong.body.message);
    // Una cuenta de empresa (OWNER) no entra al panel.
    const tenantOwner = (await owner.query('SELECT email FROM users WHERE id=$1', [alpha.ownerId])).rows[0].email;
    assert.equal((await anon.call('POST', '/auth/login', { email: tenantOwner, password: 'Old-Password-123!' })).status, 401);
    const locked = await seedAdmin('locked', ['AUDITOR']);
    const victim = new Session(locked);
    for (let i = 0; i < config.ADMIN_LOGIN_MAX_FAILURES; i++) await victim.call('POST', '/auth/login', { email: locked.email, password: 'Incorrecta-Clave-1!' });
    const afterLock = await victim.call('POST', '/auth/login', { email: locked.email, password: ADMIN_PASSWORD });
    assert.equal(afterLock.status, 401, 'la contraseña correcta no entra durante el bloqueo');
    const s = new Session(superA);
    const first = await s.call('POST', '/auth/login', { email: superA.email, password: ADMIN_PASSWORD });
    assert.match(first.setCookie ?? '', /HttpOnly/i); assert.match(first.setCookie ?? '', /SameSite=Strict/i);
    const pendingCookie = s.cookie;
    assert.equal((await s.call('GET', '/dashboard')).status, 401, 'sin MFA no hay sesión');
    assert.equal((await s.call('POST', '/auth/mfa', { code: '000000' })).status, 401);
    const mfa = await s.call('POST', '/auth/mfa', { code: await code(superA.id) });
    assert.equal(mfa.status, 200); s.csrf = mfa.body.csrfToken;
    assert.notEqual(s.cookie, pendingCookie, 'el token se rota al completar MFA');
    assert.deepEqual(mfa.body.admin.roles, ['SUPERADMIN']);
    const stale = new Session(superA); stale.cookie = pendingCookie;
    assert.equal((await stale.call('GET', '/dashboard')).status, 401);
    const dashboard = await s.call('GET', '/dashboard');
    assert.equal(dashboard.status, 200);
    assert.ok(dashboard.body.tenants.tenants_total >= 2);
    assert.equal(dashboard.body.services.database.bypassRls, false);
  });

  const sa = new Session(superA); await sa.login();
  const sb = new Session(superB); await sb.login();
  const sec = new Session(security); await sec.login();
  const sec2 = new Session(security2); await sec2.login();
  const sup = new Session(support); await sup.login();
  const sup2 = new Session(support2); await sup2.login();
  const com = new Session(commercial); await com.login();
  const aud = new Session(auditor); await aud.login();

  await t.test('credenciales de empresa, CSRF y origen se rechazan', async () => {
    assert.equal((await sa.call('GET', '/dashboard', undefined, { authorization: 'Bearer tenant-token', dpop: 'x' })).status, 401);
    const noCsrf = new Session(superA); noCsrf.cookie = sa.cookie;
    assert.equal((await noCsrf.call('POST', '/users/' + alpha.memberId + '/sessions/revoke', { reason: 'Prueba sin CSRF del panel' })).status, 403);
    assert.equal((await sa.call('POST', '/requests', {}, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await sa.call('GET', '/tenants?limit=500')).status, 400, 'validación estricta de paginación');
    assert.equal((await sa.call('GET', '/tenants?limit=5&unknown=1')).status, 400, 'sin parámetros desconocidos');
  });

  await t.test('RBAC: denegación por defecto y auditoría del rechazo', async () => {
    assert.equal((await aud.call('POST', '/requests', { type: 'TRIAL_EXTEND', tenantId: alpha.tenantId, payload: { days: 3 },
      reason: 'Auditor no puede solicitar', idempotencyKey: `aud-${randomUUID()}` })).status, 403);
    assert.equal((await sup.call('GET', '/audit')).status, 403);
    assert.equal((await com.call('GET', '/users')).status, 403);
    assert.equal((await aud.call('GET', '/security/admins')).status, 403);
    assert.equal((await aud.call('GET', '/audit')).status, 200);
    const denied = await adminOwner.query(`SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE action='ADMIN_PERMISSION_DENIED' AND admin_user_id=$1`, [support.id]);
    assert.ok(denied.rows[0].n >= 1);
  });

  await t.test('empresas: listado paginado, detalle y separación suscriptor/operadora/acceso', async () => {
    const list = await com.call('GET', `/tenants?search=${encodeURIComponent('Admin178')}&limit=10`);
    assert.equal(list.status, 200); assert.equal(list.body.total, 2);
    const detail = await com.call('GET', `/tenants/${alpha.tenantId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.access.financialRestriction, 'NOT_MANAGED_BY_PANEL');
    assert.ok(detail.body.subscriber); assert.ok(Array.isArray(detail.body.members));
    assert.equal(JSON.stringify(detail.body).includes('password_hash'), false);
    assert.equal((await com.call('GET', `/tenants/${randomUUID()}`)).status, 404);
    const subscription = await com.call('GET', `/tenants/${alpha.tenantId}/subscription`);
    assert.equal(subscription.body.authority, 'ALGOBACK');
  });

  await t.test('usuarios: búsqueda y detalle sin secretos', async () => {
    const found = await sup.call('GET', `/users?search=${alpha.slug}`);
    assert.equal(found.status, 200); assert.equal(found.body.total, 2);
    const detail = await sup.call('GET', `/users/${alpha.memberId}`);
    assert.equal(detail.status, 200);
    const text = JSON.stringify(detail.body);
    for (const secret of ['password_hash', 'passwordHash', 'mfa_secret', 'code_hash', 'token_hash']) assert.equal(text.includes(secret), false, secret);
    assert.equal(detail.body.lock[0].cause, 'MFA_FAILED_ATTEMPTS');
    assert.equal(detail.body.sessions.length, 1);
  });

  let mfaRequest: { id: string };
  await t.test('reset MFA: solicitud, verificación de identidad independiente, aprobación separada y ejecución con reautenticación', async () => {
    const key = `mfa-${randomUUID()}`;
    const body = { type: 'USER_MFA_RESET', targetUserId: alpha.memberId, payload: { tenantId: alpha.tenantId }, reason: 'Usuario perdió el teléfono; ticket 178-1', idempotencyKey: key };
    const created = await sup.call('POST', '/requests', body);
    assert.equal(created.status, 200, JSON.stringify(created.body)); mfaRequest = created.body;
    assert.equal((await sup.call('POST', '/requests', body)).body.id, mfaRequest.id, 'reintento idempotente');
    assert.equal((await sup.call('POST', '/requests', { ...body, reason: 'Otro motivo distinto del original' })).status, 409);
    assert.equal((await sup2.call('POST', '/requests', { ...body, idempotencyKey: `mfa-${randomUUID()}` })).status, 409, 'una solicitud viva por objetivo');
    // Aprobar sin verificación de identidad: rechazado por la base.
    let detail = await sb.call('GET', `/requests/${mfaRequest.id}`);
    assert.equal(detail.body.capabilities.canReview, true);
    const early = await sb.call('POST', `/requests/${mfaRequest.id}/transition`, { action: 'APPROVE', expectedVersion: detail.body.version, note: 'Aprobación sin identidad' });
    assert.equal(early.status, 409); assert.equal(early.body.code, 'PLATFORM_ADMIN_IDENTITY_VERIFICATION_REQUIRED');
    // Quien solicitó no aprueba ni verifica.
    detail = await sup.call('GET', `/requests/${mfaRequest.id}`);
    assert.equal(detail.body.capabilities.canReview, false);
    assert.equal((await sup.call('POST', `/requests/${mfaRequest.id}/transition`, { action: 'APPROVE', expectedVersion: detail.body.version, note: 'Autoaprobación' })).status, 403);
    // Ni siquiera con SQL directo como rol del panel.
    await assert.rejects((async () => {
      const client = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL }); await client.connect();
      try { await client.query(`UPDATE platform_admin_requests SET status='APPROVED',reviewer_id=requested_by,last_actor_id=requested_by,version=version+1 WHERE id=$1`, [mfaRequest.id]); }
      finally { await client.end(); }
    })(), /reviewer_id|SELF_APPROVAL|check constraint/i);
    const verify = await sec.call('POST', `/requests/${mfaRequest.id}/transition`, { action: 'VERIFY_IDENTITY', expectedVersion: detail.body.version,
      identityVerification: { method: 'VIDEO_CALL_WITH_ID', reference: 'Videollamada con cédula, ticket 178-1' } });
    assert.equal(verify.status, 200, JSON.stringify(verify.body));
    // Concurrencia: dos aprobadores simultáneos con la misma versión.
    const [one, two] = await Promise.all([
      sb.call('POST', `/requests/${mfaRequest.id}/transition`, { action: 'APPROVE', expectedVersion: verify.body.version, note: 'Identidad verificada por seguridad' }),
      sa.call('POST', `/requests/${mfaRequest.id}/transition`, { action: 'APPROVE', expectedVersion: verify.body.version, note: 'Identidad verificada por seguridad' })
    ]);
    assert.deepEqual([one.status, two.status].sort(), [200, 409]);
    detail = await sec.call('GET', `/requests/${mfaRequest.id}`);
    assert.equal(detail.body.status, 'APPROVED');
    assert.equal((await sup.call('POST', `/requests/${mfaRequest.id}/execute`, { expectedVersion: detail.body.version })).status, 403, 'el solicitante no ejecuta');
    // Ejecución crítica: exige reautenticación reciente.
    await new Promise((resolve) => setTimeout(resolve, 10));
    await adminOwner.query("UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1", [security2.id]);
    const needReauth = await sec2.call('POST', `/requests/${mfaRequest.id}/execute`, { expectedVersion: detail.body.version });
    assert.equal(needReauth.status, 428);
    await sec2.reauth();
    const executed = await sec2.call('POST', `/requests/${mfaRequest.id}/execute`, { expectedVersion: detail.body.version });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(executed.body.result.passkeysRevoked, 1);
    const membership = (await owner.query('SELECT mfa_enabled,mfa_secret_ciphertext,mfa_locked_until,mfa_last_reset_by FROM memberships WHERE id=$1', [memberMembership])).rows[0];
    assert.equal(membership.mfa_enabled, false); assert.equal(membership.mfa_secret_ciphertext, null); assert.equal(membership.mfa_last_reset_by, security2.id);
    assert.equal((await asTenant(alpha.tenantId, 'SELECT count(*)::int AS n FROM mfa_recovery_codes WHERE membership_id=$1', [memberMembership])).rows[0].n, 0);
    assert.equal((await asTenant(alpha.tenantId, 'SELECT count(*)::int AS n FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL', [alpha.memberId])).rows[0].n, 0);
    assert.equal((await asTenant(alpha.tenantId, `SELECT count(*)::int AS n FROM security_notifications WHERE user_id=$1 AND type='MFA_RESET'`, [alpha.memberId])).rows[0].n, 1);
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM user_passkeys WHERE user_id=$1 AND revoked_at IS NULL', [alpha.memberId])).rows[0].n, 0);
    const history = await adminOwner.query('SELECT to_status FROM platform_admin_request_events WHERE request_id=$1 ORDER BY version', [mfaRequest.id]);
    assert.deepEqual(history.rows.map((row) => row.to_status), ['PENDING', 'PENDING', 'APPROVED', 'EXECUTED']);
    assert.equal((await sec.call('POST', `/requests/${mfaRequest.id}/execute`, { expectedVersion: detail.body.version + 1 })).status, 403, 'terminal');
  });

  await t.test('recuperación: soporte inicia sin conocer el token; el titular fija la contraseña; un solo uso', async () => {
    const before = readdirSync(process.env.PLATFORM_MAIL_SPOOL_DIR!).length;
    const started = await sup2.call('POST', `/users/${alpha.ownerId}/password-recovery`, { reason: 'Titular solicitó recuperación por teléfono registrado' });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(started.body.delivery, 'SPOOLED');
    assert.equal(JSON.stringify(started.body).includes('token='), false, 'el operador no recibe el enlace');
    const files = readdirSync(process.env.PLATFORM_MAIL_SPOOL_DIR!).sort();
    assert.equal(files.length, before + 1);
    const mail = JSON.parse(readFileSync(`${process.env.PLATFORM_MAIL_SPOOL_DIR}/${files.at(-1)}`, 'utf8'));
    const token = /#token=([A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
    assert.ok(token);
    const stored = (await owner.query('SELECT token_hash FROM password_recovery_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1', [alpha.ownerId])).rows[0];
    assert.notEqual(stored.token_hash, token); assert.equal(stored.token_hash, recovery.recoveryTokenHash(token!));
    // Anti toma de control: quien inició la recuperación no solicita un reset de MFA del mismo usuario.
    const takeover = await sup2.call('POST', '/requests', { type: 'USER_MFA_RESET', targetUserId: alpha.ownerId, payload: {},
      reason: 'Intento de combinar recuperación y MFA', idempotencyKey: `tk-${randomUUID()}` });
    assert.equal(takeover.status, 409); assert.equal(takeover.body.code, 'TAKEOVER_SEGREGATION');
    // El titular consume el token con el rol runtime del API público.
    const authBefore = (await owner.query('SELECT auth_version FROM users WHERE id=$1', [alpha.ownerId])).rows[0].auth_version;
    await runtime.query('BEGIN');
    const weak = await recovery.consumeRecoveryToken(runtime as never, token!, 'corta');
    assert.equal(weak.ok, false); await runtime.query('ROLLBACK');
    await runtime.query('BEGIN');
    const done = await recovery.consumeRecoveryToken(runtime as never, token!, 'Nueva-Clave-Del-Titular-9!');
    await runtime.query('COMMIT');
    assert.equal(done.ok, true);
    const user = (await owner.query('SELECT auth_version,password_hash FROM users WHERE id=$1', [alpha.ownerId])).rows[0];
    assert.equal(user.auth_version, authBefore + 1);
    assert.equal(await bcrypt.compare('Nueva-Clave-Del-Titular-9!', user.password_hash), true);
    await runtime.query('BEGIN');
    assert.equal((await recovery.consumeRecoveryToken(runtime as never, token!, 'Otra-Clave-Distinta-9!')).ok, false, 'un solo uso');
    await runtime.query('ROLLBACK');
    await assert.rejects(runtime.query('DELETE FROM password_recovery_tokens'), /permission denied/);
  });

  await t.test('trials: límites, solicitud comercial, aprobación y ejecución por otra persona', async () => {
    assert.equal((await com.call('POST', '/requests', { type: 'TRIAL_EXTEND', tenantId: beta.tenantId, payload: { days: config.ADMIN_TRIAL_MAX_EXTENSION_DAYS + 1 },
      reason: 'Extensión por encima del límite', idempotencyKey: `tr-${randomUUID()}` })).status, 422);
    const before = (await asTenant(beta.tenantId, 'SELECT ends_at FROM subscription_trial_periods WHERE tenant_id=$1 AND closed_at IS NULL', [beta.tenantId])).rows[0].ends_at;
    const created = await com.call('POST', '/requests', { type: 'TRIAL_EXTEND', tenantId: beta.tenantId, payload: { days: 10 },
      reason: 'Cliente en evaluación con contador externo', idempotencyKey: `tr-${randomUUID()}` });
    assert.equal(created.status, 200);
    const approved = await sa.call('POST', `/requests/${created.body.id}/transition`, { action: 'APPROVE', expectedVersion: 1, note: 'Extensión justificada' });
    assert.equal(approved.status, 200);
    assert.equal((await com.call('POST', `/requests/${created.body.id}/execute`, { expectedVersion: 2 })).status, 403);
    const executed = await sb.call('POST', `/requests/${created.body.id}/execute`, { expectedVersion: 2 });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    const after = (await asTenant(beta.tenantId, 'SELECT ends_at FROM subscription_trial_periods WHERE tenant_id=$1 AND closed_at IS NULL', [beta.tenantId])).rows[0].ends_at;
    assert.equal(after.getTime() - before.getTime(), 10 * 86_400_000);
    const internal = await owner.query(`SELECT count(*)::int AS n FROM internal_platform_audit_log WHERE tenant_id=$1 AND action='PLATFORM_TRIAL_EXTEND' AND external_actor_id=$2`, [beta.tenantId, superB.id]);
    assert.equal(internal.rows[0].n, 1);
  });

  await t.test('entrega entre bases: efecto confirmado y fallo de confirmación administrativa se recupera sin repetirlo',async()=>{
    const tenant=await seedTenant('Delivery failure179');
    const created=await com.call('POST','/requests',{type:'TRIAL_EXTEND',tenantId:tenant.tenantId,payload:{days:3},reason:'Prueba de confirmación entre bases',idempotencyKey:`fault-${randomUUID()}`});
    assert.equal(created.status,200);
    const approved=await sa.call('POST',`/requests/${created.body.id}/transition`,{action:'APPROVE',expectedVersion:1,note:'Prueba de recuperación autorizada'});assert.equal(approved.status,200);
    const before=(await asTenant(tenant.tenantId,'SELECT ends_at FROM subscription_trial_periods WHERE tenant_id=$1 AND closed_at IS NULL',[tenant.tenantId])).rows[0].ends_at;
    await adminOwner.query(`CREATE FUNCTION test_delivery_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'SYNTHETIC_ADMIN_CONFIRMATION_FAILURE';END $$`);
    await adminOwner.query(`CREATE TRIGGER test_delivery_failure BEFORE UPDATE ON platform_admin_requests FOR EACH ROW WHEN(NEW.id='${created.body.id}'::uuid AND NEW.status='EXECUTED') EXECUTE FUNCTION test_delivery_failure()`);
    try{
      const failed=await sb.call('POST',`/requests/${created.body.id}/execute`,{expectedVersion:2});assert.equal(failed.status,500,JSON.stringify(failed.body));
      assert.equal((await adminOwner.query('SELECT status FROM platform_admin_requests WHERE id=$1',[created.body.id])).rows[0].status,'APPROVED');
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM admin_integration_receipts WHERE command_key=$1',[`admreq:${created.body.id}`])).rows[0].n,1);
      const current=await sa.call('GET',`/requests/${created.body.id}`);
      const canceled=await sa.call('POST',`/requests/${created.body.id}/transition`,{action:'CANCEL',expectedVersion:current.body.version,note:'Intento posterior al efecto confirmado'});assert.equal(canceled.status,409,JSON.stringify(canceled.body));
    }finally{await adminOwner.query('DROP TRIGGER test_delivery_failure ON platform_admin_requests');await adminOwner.query('DROP FUNCTION test_delivery_failure()');}
    const current=await sb.call('GET',`/requests/${created.body.id}`);
    const retried=await sb.call('POST',`/requests/${created.body.id}/execute`,{expectedVersion:current.body.version});assert.equal(retried.status,200,JSON.stringify(retried.body));
    const after=(await asTenant(tenant.tenantId,'SELECT ends_at FROM subscription_trial_periods WHERE tenant_id=$1 AND closed_at IS NULL',[tenant.tenantId])).rows[0].ends_at;
    assert.equal(after.getTime()-before.getTime(),3*86400000);
    assert.equal((await owner.query("SELECT count(*)::int AS n FROM internal_platform_audit_log WHERE tenant_id=$1 AND action='PLATFORM_TRIAL_EXTEND'",[tenant.tenantId])).rows[0].n,1);
    assert.equal((await adminOwner.query('SELECT status FROM platform_admin_requests WHERE id=$1',[created.body.id])).rows[0].status,'EXECUTED');
  });

  await t.test('suspensión de plataforma: bloqueo de acceso por solicitud aprobada, sin tocar datos financieros', async () => {
    const created = await com.call('POST', '/requests', { type: 'TENANT_SUSPEND', tenantId: beta.tenantId, payload: {},
      reason: 'Uso abusivo confirmado del período de prueba', idempotencyKey: `su-${randomUUID()}` });
    assert.equal(created.status, 200);
    assert.equal((await sec.call('POST', `/requests/${created.body.id}/transition`, { action: 'APPROVE', expectedVersion: 1, note: 'Sin rol para aprobar' })).status, 403);
    const info = await sa.call('POST', `/requests/${created.body.id}/transition`, { action: 'REQUEST_INFO', expectedVersion: 1, note: 'Adjunta la evidencia del abuso' });
    assert.equal(info.status, 200);
    assert.equal((await sa.call('POST', `/requests/${created.body.id}/transition`, { action: 'PROVIDE_INFO', expectedVersion: 2, note: 'Intento ajeno' })).status, 403);
    assert.equal((await com.call('POST', `/requests/${created.body.id}/transition`, { action: 'PROVIDE_INFO', expectedVersion: 2, note: 'Evidencia en ticket 178-9' })).status, 200);
    assert.equal((await sa.call('POST', `/requests/${created.body.id}/transition`, { action: 'APPROVE', expectedVersion: 3, note: 'Evidencia revisada' })).status, 200);
    await sec.reauth();
    const executed = await sec.call('POST', `/requests/${created.body.id}/execute`, { expectedVersion: 4 });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    const org = (await owner.query('SELECT is_active,platform_suspended_at,platform_suspended_by FROM organizations WHERE id=$1', [beta.tenantId])).rows[0];
    assert.equal(org.is_active, false); assert.equal(org.platform_suspended_by, security.id);
  });

  await t.test('desbloqueo según la causa real', async () => {
    await owner.query(`UPDATE memberships SET mfa_failed_attempts=5,mfa_locked_until=now()+interval '1 hour' WHERE tenant_id=$1 AND user_id=$2`, [beta.tenantId, beta.memberId]);
    const created = await sup.call('POST', '/requests', { type: 'USER_ACCESS_UNLOCK', targetUserId: beta.memberId, payload: { tenantId: beta.tenantId },
      reason: 'Usuario verificado por llamada al número registrado', idempotencyKey: `un-${randomUUID()}` });
    assert.equal(created.status, 200);
    assert.equal((await sec.call('POST', `/requests/${created.body.id}/transition`, { action: 'APPROVE', expectedVersion: 1, note: 'Bloqueo por intentos confirmado' })).status, 200);
    const executed = await sec.call('POST', `/requests/${created.body.id}/execute`, { expectedVersion: 2 });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(executed.body.result.cause, 'MFA_FAILED_ATTEMPTS');
    assert.equal((await owner.query('SELECT mfa_locked_until FROM memberships WHERE tenant_id=$1 AND user_id=$2', [beta.tenantId, beta.memberId])).rows[0].mfa_locked_until, null);
  });

  await t.test('instituciones: lista transversal sin BYPASSRLS y contrato de decisión acotado', async () => {
    const pending = await sec.call('GET', '/institutions/pending');
    assert.equal(pending.status, 200); assert.ok(Array.isArray(pending.body.items));
    assert.equal((await com.call('POST', `/institutions/${alpha.tenantId}/links/${randomUUID()}/decision`, { decision: 'APPROVE', expectedVersion: 1, reason: 'Sin permiso de decisión' })).status, 403);
    const missing = await sec.call('POST', `/institutions/${alpha.tenantId}/links/${randomUUID()}/decision`, { decision: 'REJECT', expectedVersion: 1, reason: 'Vinculación inexistente' });
    assert.equal(missing.status, 404);
    const view = await sec.call('GET', `/institutions/${alpha.tenantId}`);
    assert.equal(view.status, 200); assert.match(view.body.notice, /no habilita Ahorro/);
    // El contrato definer exige el contexto de la misma empresa y un administrador con rol de seguridad.
    const client = new pg.Client({ connectionString: process.env.ADMIN_INTEGRATION_DATABASE_URL }); await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [beta.tenantId]);
      await assert.rejects(client.query('SELECT platform_admin_institution_decision_179($1,$2,$3,1,$4,$5)', [alpha.tenantId, randomUUID(), 'APPROVE', security.id, 'Contexto de otra empresa']), /PLATFORM_ADMIN_TENANT_CONTEXT/);
      await client.query('ROLLBACK'); await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [alpha.tenantId]);
      await assert.rejects(client.query('SELECT platform_admin_institution_decision_179($1,$2,$3,1,$4,$5)', [alpha.tenantId, randomUUID(), 'APPROVE', commercial.id, 'Rol sin facultad']), /PLATFORM_ADMIN_ACTOR_INVALID/);
      await client.query('ROLLBACK');
    } finally { await client.end(); }
    await assert.rejects(runtime.query('SELECT platform_admin_institution_decision_179($1,$2,$3,1,$4,$5)', [alpha.tenantId, randomUUID(), 'APPROVE', security.id, 'Runtime público']), /permission denied/);
  });

  await t.test('aislamiento real de bases y puente limitado sin finanzas ni secretos',async()=>{
    for(const table of ['platform_admin_users','platform_admin_sessions','platform_admin_requests','platform_admin_audit_log']){
      await assert.rejects(runtime.query(`SELECT 1 FROM ${table} LIMIT 1`),{code:'42P01'},'No debe existir almacenamiento administrativo en principal');
    }
    const foreign=new URL(process.env.ADMIN_TEST_RUNTIME_URL!);foreign.pathname=new URL(process.env.ADMIN_DATABASE_URL!).pathname;
    const publicToAdmin=new pg.Client({connectionString:foreign.href});await assert.rejects(publicToAdmin.connect(),{code:'42501'});await publicToAdmin.end();
    const reverse=new URL(process.env.ADMIN_DATABASE_URL!);reverse.pathname=new URL(process.env.ADMIN_TEST_RUNTIME_URL!).pathname;
    const adminToMain=new pg.Client({connectionString:reverse.href});await assert.rejects(adminToMain.connect(),{code:'42501'});await adminToMain.end();
    const bridge=new pg.Client({connectionString:process.env.ADMIN_INTEGRATION_DATABASE_URL});await bridge.connect();
    const panel=new pg.Client({connectionString:process.env.ADMIN_DATABASE_URL});await panel.connect();
    try{
      for(const sql of ['SELECT 1 FROM loans LIMIT 1','SELECT 1 FROM payments LIMIT 1','SELECT 1 FROM accounting_journal_entries LIMIT 1','SELECT 1 FROM customer_accounts LIMIT 1','SELECT password_hash FROM users LIMIT 1','SELECT mfa_secret_ciphertext FROM memberships LIMIT 1','SELECT code_hash FROM mfa_recovery_codes LIMIT 1'])await assert.rejects(bridge.query(sql),{code:'42501'},sql);
      await assert.rejects(panel.query('UPDATE platform_admin_audit_log SET reason=NULL'),/APPEND_ONLY|permission denied/);
      await assert.rejects(panel.query('DELETE FROM platform_admin_audit_log'),/APPEND_ONLY|permission denied/);
      const role=(await panel.query('SELECT rolbypassrls,rolsuper FROM pg_roles WHERE rolname=current_user')).rows[0];assert.equal(role.rolbypassrls,false);assert.equal(role.rolsuper,false);
      assert.equal((await bridge.query('SELECT count(*)::int AS n FROM auth_sessions')).rows[0].n,0);
      const bridgeToAdmin=new URL(process.env.ADMIN_INTEGRATION_DATABASE_URL!);bridgeToAdmin.pathname=new URL(process.env.ADMIN_DATABASE_URL!).pathname;const denied=new pg.Client({connectionString:bridgeToAdmin.href});await assert.rejects(denied.connect(),{code:'42501'});await denied.end();
    }finally{await panel.end();await bridge.end();}
  });

  await t.test('seguridad: alta con activación, MFA en la activación, sin autoconcesión y último superadministrador', async () => {
    await adminOwner.query("UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour' WHERE admin_user_id=$1", [superA.id]);
    assert.equal((await sa.call('POST', '/security/admins', { email: 'nuevo@platform.test', displayName: 'Nuevo Admin', roles: ['AUDITOR'], reason: 'Alta de auditor interno' })).status, 428, 'reautenticación');
    await sa.reauth();
    const created = await sa.call('POST', '/security/admins', { email: `nuevo-${randomUUID().slice(0, 6)}@platform.test`, displayName: 'Nuevo Admin', roles: ['AUDITOR'], reason: 'Alta de auditor interno' });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const anon = new Session({ id: created.body.id, email: '' });
    const inspect = await anon.call('POST', '/auth/activation/inspect', { token: created.body.activationToken });
    assert.equal(inspect.status, 200);
    const activationCode = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(inspect.body.totpSecret) }).generate();
    assert.equal((await anon.call('POST', '/auth/activation/complete', { token: created.body.activationToken, password: 'corta', enrollment: inspect.body.enrollment, code: activationCode })).status, 422);
    const activated = await anon.call('POST', '/auth/activation/complete', { token: created.body.activationToken, password: 'Auditor-Clave-Larga-178!', enrollment: inspect.body.enrollment, code: activationCode });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.equal((await anon.call('POST', '/auth/activation/complete', { token: created.body.activationToken, password: 'Auditor-Clave-Larga-178!', enrollment: inspect.body.enrollment, code: activationCode })).status, 404, 'un solo uso');
    assert.equal((await sa.call('POST', `/security/admins/${superA.id}/roles/grant`, { role: 'AUDITOR', reason: 'Autoconcesión de rol' })).status, 409);
    assert.equal((await sa.call('POST', `/security/admins/${superB.id}/roles/revoke`, { role: 'SUPERADMIN', reason: 'Retiro de superadministrador' })).status, 200);
    assert.equal((await sb.call('GET', '/dashboard')).status, 401, 'cambiar roles invalida las sesiones del afectado');
    // Ahora superA es el único superadministrador activo: nadie puede dejar la plataforma sin uno.
    const lastSuper = await adminOwner.query(`SELECT count(*)::int AS n FROM platform_admin_role_grants g JOIN platform_admin_users u ON u.id=g.admin_user_id
      WHERE g.role='SUPERADMIN' AND g.revoked_at IS NULL AND u.status='ACTIVE'`);
    assert.equal(lastSuper.rows[0].n, 1);
  });

  await t.test('recuperación local TOTP: contraseña y factor nuevo, sesiones revocadas y auditoría atómica', async (rt) => {
    // Instancia independiente: conserva el limitador real sin acumular los intentos de otros casos.
    const recoveryServer = createAdminApp(config).listen(0, '127.0.0.1');
    await new Promise((resolve) => recoveryServer.once('listening', resolve));
    rt.after(() => recoveryServer.close());
    const recoveryBase = `http://127.0.0.1:${(recoveryServer.address() as AddressInfo).port}`;
    const { recoverAdminTotp } = await import('../src/admin/local-mfa-recovery.js');
    const { openSecret } = await import('../src/admin/crypto.js');
    const target = await seedAdmin('local-recovery', ['AUDITOR']);
    const active = new Session(target, recoveryBase); await active.login();
    const pending = new Session(target, recoveryBase);
    assert.equal((await pending.call('POST', '/auth/login', { email: target.email, password: ADMIN_PASSWORD })).status, 200);
    const snapshot = async () => (await adminOwner.query('SELECT * FROM platform_admin_users WHERE id=$1', [target.id])).rows[0];
    const before = await snapshot();
    const roles = (await adminOwner.query('SELECT * FROM platform_admin_role_grants WHERE admin_user_id=$1', [target.id])).rows;
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    const newCode = () => new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
    const input = { email: target.email, password: ADMIN_PASSWORD, secret, code: newCode(), reason: 'Factor expuesto en un ensayo local' };
    await assert.rejects(recoverAdminTotp(config, { ...input, password: 'Incorrecta' }), /denegada/);
    await assert.rejects(recoverAdminTotp(config, { ...input, code: 'invalido' }), /no coincide/);
    assert.deepEqual(await snapshot(), before, 'los negativos no modifican el usuario');
    assert.equal((await adminOwner.query("SELECT count(*)::int n FROM platform_admin_sessions WHERE admin_user_id=$1 AND revoked_at IS NULL", [target.id])).rows[0].n, 2);
    const runtimeRole = new URL(process.env.ADMIN_DATABASE_URL!).username;
    assert.match(runtimeRole, /^[a-z_]+$/);
    await adminOwner.query(`REVOKE INSERT ON platform_admin_audit_log FROM "${runtimeRole}"`);
    try {
      await assert.rejects(recoverAdminTotp(config, { ...input, code: newCode() }), /permission denied/);
      assert.deepEqual(await snapshot(), before, 'sin auditoría se revierte también el factor y auth_version');
      assert.equal((await adminOwner.query('SELECT count(*)::int n FROM platform_admin_sessions WHERE admin_user_id=$1 AND revoked_at IS NULL', [target.id])).rows[0].n, 2);
    } finally {
      await adminOwner.query(`GRANT INSERT ON platform_admin_audit_log TO "${runtimeRole}"`);
    }
    const result = await recoverAdminTotp(config, { ...input, code: newCode() });
    assert.equal(result.sessionsRevoked, 2);
    const after = await snapshot();
    assert.equal(after.auth_version, before.auth_version + 1);
    for (const field of ['id', 'email', 'password_hash', 'status', 'password_changed_at', 'created_at', 'created_via', 'failed_attempts']) {
      assert.deepEqual(after[field], before[field], field);
    }
    assert.deepEqual((await adminOwner.query('SELECT * FROM platform_admin_role_grants WHERE admin_user_id=$1', [target.id])).rows, roles);
    assert.equal(openSecret(config.mfaKey, { ciphertext: after.mfa_secret_ciphertext, iv: after.mfa_secret_iv, authTag: after.mfa_secret_auth_tag, keyVersion: after.mfa_key_version }), secret);
    assert.equal((await active.call('GET', '/dashboard')).status, 401);
    assert.equal((await pending.call('POST', '/auth/mfa', { code: newCode() })).status, 401);
    const fresh = new Session(target, recoveryBase);
    const login = await fresh.call('POST', '/auth/login', { email: target.email, password: ADMIN_PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal((await fresh.call('POST', '/auth/mfa', { code: await code(target.id) })).status, 401, 'el factor antiguo ya no autentica');
    assert.equal((await fresh.call('POST', '/auth/mfa', { code: newCode() })).status, 401, 'no se reutiliza el código de recuperación');
    secrets.set(target.id, secret);
    used.set(target.id, Number(after.mfa_last_counter));
    const verified = await fresh.call('POST', '/auth/mfa', { code: await code(target.id) });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const audit = (await adminOwner.query("SELECT * FROM platform_admin_audit_log WHERE admin_user_id=$1 AND action='ADMIN_MFA_RECOVERED_LOCALLY'", [target.id])).rows;
    assert.equal(audit.length, 1);
    assert.equal(audit[0].reason, input.reason);
    assert.equal(audit[0].metadata.sessionsRevoked, 2);
    assert.ok(!JSON.stringify(audit).includes(secret));
    // bootstrap-env del padre ya creó estas tres variables efímeras; el hijo debe
    // comenzar con el entorno Admin original, igual que un proceso independiente.
    const cliEnv = { ...process.env };
    for (const name of ['DATABASE_URL', 'JWT_SECRET', 'MFA_ENCRYPTION_KEY']) delete cliEnv[name];
    const interactive = spawnSync('python3', ['../deployment/tests/admin-mfa-recovery-pty.py', process.execPath, process.cwd()], {
      env: cliEnv, input: JSON.stringify({ email: target.email, password: ADMIN_PASSWORD }), encoding: 'utf8', timeout: 30_000
    });
    assert.equal(interactive.status, 0, interactive.stderr);
    assert.match(interactive.stdout, /PASS/);
    assert.equal((await adminOwner.query("SELECT count(*)::int n FROM platform_admin_audit_log WHERE admin_user_id=$1 AND action='ADMIN_MFA_RECOVERED_LOCALLY'", [target.id])).rows[0].n, 2);
    assert.equal((await fresh.call('GET', '/dashboard')).status, 401, 'la CLI también invalida la sesión nueva');
    await adminOwner.query("UPDATE platform_admin_users SET status='DISABLED' WHERE id=$1", [target.id]);
    await assert.rejects(recoverAdminTotp(config, { ...input, code: newCode() }), /denegada/);
    await adminOwner.query("UPDATE platform_admin_users SET status='ACTIVE',locked_until=now()+interval '1 hour' WHERE id=$1", [target.id]);
    await assert.rejects(recoverAdminTotp(config, { ...input, code: newCode() }), /denegada/);
  });

  await t.test('red: CIDR deniega por defecto, ignora X-Forwarded-For y solo confía X-Real-IP del proxy local', async () => {
    const strict = createAdminApp({ ...config, allowedCidrs: (await import('../src/admin/network.js')).parseCidrList('10.32.200.0/24') }).listen(0, '127.0.0.1');
    await new Promise((resolve) => strict.once('listening', resolve));
    const proxied = createAdminApp({ ...config, ADMIN_TRUSTED_PROXY: '127.0.0.1', allowedCidrs: (await import('../src/admin/network.js')).parseCidrList('10.32.200.0/24') }).listen(0, '127.0.0.1');
    await new Promise((resolve) => proxied.once('listening', resolve));
    try {
      const strictUrl = `http://127.0.0.1:${(strict.address() as AddressInfo).port}/admin-api/health`;
      const proxiedUrl = `http://127.0.0.1:${(proxied.address() as AddressInfo).port}/admin-api/health`;
      assert.equal((await fetch(strictUrl)).status, 403);
      assert.equal((await fetch(strictUrl, { headers: { 'x-forwarded-for': '10.32.200.5', 'x-real-ip': '10.32.200.5' } })).status, 403);
      assert.equal((await fetch(proxiedUrl, { headers: { 'x-real-ip': '10.32.200.5' } })).status, 200);
      assert.equal((await fetch(proxiedUrl, { headers: { 'x-real-ip': '10.32.201.5' } })).status, 403);
      assert.equal((await fetch(proxiedUrl, { headers: { 'x-forwarded-for': '10.32.200.5' } })).status, 403);
    } finally { strict.close(); proxied.close(); }
    // La respuesta de red no espera la escritura asíncrona de auditoría.
    // Esperar persistencia evita medir el scheduler; conserva el mismo mínimo exigido.
    let denials = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      denials = (await adminOwner.query(`SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE action='ADMIN_NETWORK_DENIED'`)).rows[0].n;
      if (denials >= 3) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(denials >= 3);
  });

  await t.test('corte de transición: sesiones ACTIVE y MFA_PENDING antiguas no autentican',async()=>{
    for(const stage of ['ACTIVE','MFA_PENDING']){
      const raw=randomUUID(),hash=createHash('sha256').update(raw).digest('hex');
      await adminOwner.query(`INSERT INTO platform_admin_sessions(admin_user_id,token_hash,csrf_token_hash,stage,auth_version,created_at,idle_expires_at,absolute_expires_at,mfa_verified_at)
        SELECT u.id,$2,repeat('f',64),$3::varchar,u.auth_version,d.sessions_valid_from-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',CASE WHEN $3::varchar='ACTIVE' THEN now() END FROM platform_admin_users u CROSS JOIN admin_database_identity d WHERE u.id=$1`,[superA.id,hash,stage]);
      const old=new Session(superA);old.cookie=`${config.cookieName}=${raw}`;
      const result=stage==='ACTIVE'?await old.call('GET','/dashboard'):await old.call('POST','/auth/mfa',{code:'000000'});
      assert.equal(result.status,401,JSON.stringify(result.body));
      assert.equal((await adminOwner.query('SELECT count(*)::int AS n FROM platform_admin_sessions WHERE token_hash=$1',[hash])).rows[0].n,1,'se conserva la historia sin autenticar el token antiguo');
    }
  });

  await t.test('MVP: correo deshabilitado y aprobación/documentos privados bloqueados también por API directa',async()=>{
    const previous=process.env.PLATFORM_MAIL_MODE;process.env.PLATFORM_MAIL_MODE='disabled';
    const before=(await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens')).rows[0].n;
    const commands=(await adminOwner.query('SELECT count(*)::int AS n FROM platform_admin_integration_commands')).rows[0].n;
    try{
      const current=await sec.call('GET','/auth/session');sec.csrf=current.body.csrfToken;
      assert.equal(current.body.admin.features.passwordRecovery,false);
      assert.equal(current.body.admin.features.institutionApproval,false);
      const recovery=await sec.call('POST',`/users/${alpha.ownerId}/password-recovery`,{reason:'No debe generar un enlace sin entrega'});
      assert.equal(recovery.status,503);assert.equal(recovery.body.code,'PASSWORD_RECOVERY_UNAVAILABLE');
      const approval=await sec.call('POST',`/institutions/${alpha.tenantId}/links/${randomUUID()}/decision`,{decision:'APPROVE',expectedVersion:1,reason:'Intento directo sin revisión documental segura'});
      assert.equal(approval.status,503,JSON.stringify(approval.body));assert.equal(approval.body.code,'INSTITUTION_APPROVAL_UNAVAILABLE');
      const document=await sec.call('GET',`/institutions/${alpha.tenantId}/documents/${randomUUID()}`);
      assert.equal(document.status,503);assert.equal(document.body.code,'INSTITUTION_DOCUMENT_REVIEW_UNAVAILABLE');
      assert.equal((await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens')).rows[0].n,before);
      assert.equal((await adminOwner.query('SELECT count(*)::int AS n FROM platform_admin_integration_commands')).rows[0].n,commands);
      assert.equal((await sec.call('GET','/institutions/pending')).status,200,'se conservan las consultas seguras');
    }finally{if(previous===undefined)delete process.env.PLATFORM_MAIL_MODE;else process.env.PLATFORM_MAIL_MODE=previous;}
  });

  // --- Auditoría de seguridad 2026-10-31: escenarios adversarios de autoridad y recuperación ---
  /** Huella de las tablas financieras/comerciales raíz de una empresa: la recuperación nunca la cambia. */
  async function financialFingerprint(tenantId: string) {
    const roots = (await owner.query('SELECT unnest(financial_operator_roots_177()) AS t')).rows.map((r) => r.t as string)
      .filter((name) => /^[a-z_0-9]+$/.test(name));
    const parts: string[] = [];
    for (const table of roots) {
      if (!(await owner.query('SELECT to_regclass($1) IS NOT NULL AS ok', [`public.${table}`])).rows[0].ok) continue;
      const row = (await asTenant(tenantId, `SELECT count(*)::int AS n,coalesce(md5(string_agg(md5(t::text),'' ORDER BY md5(t::text))),'') AS h FROM ${table} t`)).rows[0];
      parts.push(`${table}:${row.n}:${row.h}`);
    }
    return parts.join('|');
  }
  // Servidor propio para estos escenarios: necesitan ingresos adicionales y el límite real (20) ya lo consumen
  // las pruebas anteriores desde la misma IP. Misma base, roles y código; solo cambia ese límite.
  const boundaryServer = createAdminApp(loadAdminConfig({ ...process.env, ADMIN_AUTH_RATE_LIMIT_MAX: '200' })).listen(0, '127.0.0.1');
  await new Promise((resolve) => boundaryServer.once('listening', resolve));
  t.after(() => { boundaryServer.close(); });
  const boundaryBase = `http://127.0.0.1:${(boundaryServer.address() as AddressInfo).port}`;
  const guardOff = async (sql: string, values: unknown[]) => {
    // Solo en la base desechable: simula el paso del tiempo sin abrir una vía en el producto.
    const triggers = ['platform_admin_request_guard_178', 'platform_admin_request_history_178'];
    for (const name of triggers) await adminOwner.query(`ALTER TABLE platform_admin_requests DISABLE TRIGGER ${name}`);
    try { await adminOwner.query(sql, values); }
    finally { for (const name of triggers) await adminOwner.query(`ALTER TABLE platform_admin_requests ENABLE TRIGGER ${name}`); }
  };

  await t.test('frontera: cabeceras falsificadas, cookies públicas y asignación masiva no conceden autoridad', async () => {
    const anon = new Session(auditor);
    for (const headers of [{ 'x-admin-roles': 'SUPERADMIN' }, { 'x-user-id': superA.id, 'x-tenant-id': alpha.tenantId },
      { cookie: 'algocredito_refresh=public-session-cookie-value-000000' }, { authorization: 'Bearer tenant-owner-token', dpop: 'proof' }]) {
      assert.equal((await anon.call('GET', '/security/admins', undefined, headers)).status, 401, JSON.stringify(headers));
    }
    assert.equal((await aud.call('GET', '/security/admins', undefined, { 'x-admin-roles': 'SUPERADMIN' })).status, 403, 'un rol declarado no eleva');
    assert.equal((await aud.call('POST', '/security/admins/' + superB.id + '/roles/grant', { role: 'SUPERADMIN', reason: 'Escalada por cabecera' },
      { 'x-admin-roles': 'SUPERADMIN' })).status, 403);
    const extra = await sup.call('POST', '/requests', { type: 'USER_ACCESS_UNLOCK', targetUserId: beta.memberId, payload: {}, reason: 'Asignación masiva de estado',
      idempotencyKey: `mass-${randomUUID()}`, status: 'APPROVED', reviewerId: superB.id });
    assert.equal(extra.status, 400, 'campos de estado protegidos rechazados');
    assert.equal((await sec.call('POST', `/institutions/${alpha.tenantId}/links/${randomUUID()}/decision`,
      { decision: 'APPROVE', expectedVersion: 1, reason: 'Aprobación con campos extra', reviewedBy: superA.id })).status, 400);
    // El rol técnico del panel no borra solicitudes ni desactiva la bitácora.
    const panel = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL }); await panel.connect();
    try {
      await assert.rejects(panel.query('DELETE FROM platform_admin_requests WHERE false'), /permission denied/);
      await assert.rejects(panel.query('DELETE FROM platform_admin_audit_log WHERE false'), /permission denied/);
      await assert.rejects(panel.query('UPDATE platform_admin_audit_log SET reason=reason WHERE false'), /permission denied/);
      await assert.rejects(panel.query('ALTER TABLE platform_admin_audit_log DISABLE TRIGGER ALL'), /must be owner/);
      await assert.rejects(panel.query('DELETE FROM platform_admin_request_events WHERE false'), /permission denied/);
    } finally { await panel.end(); }
  });

  await t.test('soporte no usa el panel sobre su propia cuenta de empresa', async () => {
    const selfId = randomUUID();
    await owner.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,'Cuenta propia de soporte',$2,$3,$4)`,
      [selfId, `self-${selfId.slice(0, 8)}`, support.email.toUpperCase(), await bcrypt.hash('Old-Password-123!', 4)]);
    await owner.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'VIEWER',id FROM roles WHERE tenant_id=$1 AND code='VIEWER'`, [beta.tenantId, selfId]);
    const before = (await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens WHERE user_id=$1', [selfId])).rows[0].n;
    const recoveryAttempt = await sup.call('POST', `/users/${selfId}/password-recovery`, { reason: 'Recupero mi propia cuenta por el panel' });
    assert.equal(recoveryAttempt.status, 409); assert.equal(recoveryAttempt.body.code, 'ADMIN_SELF_TARGET');
    const mfaAttempt = await sup.call('POST', '/requests', { type: 'USER_MFA_RESET', targetUserId: selfId, payload: {},
      reason: 'Restablezco mi propio factor', idempotencyKey: `self-${randomUUID()}` });
    assert.equal(mfaAttempt.status, 409); assert.equal(mfaAttempt.body.code, 'ADMIN_SELF_TARGET');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens WHERE user_id=$1', [selfId])).rows[0].n, before);
  });

  await t.test('cambio reciente de correo: soporte no envía recuperación ni restablece MFA (enfriamiento)', async () => {
    const membership = (await owner.query('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2', [beta.tenantId, beta.ownerId])).rows[0].id;
    await asTenant(beta.tenantId, `INSERT INTO audit_logs(tenant_id,user_id,action,entity_type,entity_id,metadata)
      VALUES($1,$2,'MEMBER_LOGIN_IDENTITY_CHANGED','membership',$3,'{"emailChanged":true,"usernameChanged":false}')`, [beta.tenantId, beta.ownerId, membership]);
    const tokens = (await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens WHERE user_id=$1', [beta.ownerId])).rows[0].n;
    const recoveryAttempt = await sup2.call('POST', `/users/${beta.ownerId}/password-recovery`, { reason: 'El titular dice que cambió su correo' });
    assert.equal(recoveryAttempt.status, 409); assert.equal(recoveryAttempt.body.code, 'IDENTITY_RECENTLY_CHANGED');
    const mfaAttempt = await sec.call('POST', '/requests', { type: 'USER_MFA_RESET', targetUserId: beta.ownerId, payload: {},
      reason: 'Nuevo correo y sin factor', idempotencyKey: `cool-${randomUUID()}` });
    assert.equal(mfaAttempt.status, 409); assert.equal(mfaAttempt.body.code, 'IDENTITY_RECENTLY_CHANGED');
    assert.equal((await owner.query('SELECT count(*)::int AS n FROM password_recovery_tokens WHERE user_id=$1', [beta.ownerId])).rows[0].n, tokens);
  });

  await t.test('recuperación excepcional: caducidad, aprobador desactivado, enlaces previos invalidados y sin efecto financiero', async () => {
    // Aprobador propio: las pruebas anteriores retiran roles y sesiones de los administradores de la siembra.
    const approverAdmin = await seedAdmin('approver', ['SECURITY_ADMIN']);
    const approver = new Session(approverAdmin, boundaryBase); await approver.login();
    const fingerprint = await financialFingerprint(beta.tenantId);
    const live = await recovery.issueRecoveryToken(owner as never, { userId: beta.memberId, initiatedBy: 'SELF', ip: null });
    const created = await sup.call('POST', '/requests', { type: 'USER_MFA_RESET', targetUserId: beta.memberId, payload: { tenantId: beta.tenantId },
      reason: 'Perdió teléfono y correo; ticket SEC-2026-10-31', idempotencyKey: `exc-${randomUUID()}` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id as string;
    let detail = await sec.call('GET', `/requests/${id}`);
    const verified = await sec.call('POST', `/requests/${id}/transition`, { action: 'VERIFY_IDENTITY', expectedVersion: detail.body.version,
      identityVerification: { method: 'IN_PERSON_ID', reference: 'Presencial con cédula, expediente SEC-1031' } });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    const approved = await approver.call('POST', `/requests/${id}/transition`, { action: 'APPROVE', expectedVersion: verified.body.version, note: 'Identidad verificada en persona' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    await sec2.reauth();
    // Aprobación caducada: sin comando, sin efecto.
    await guardOff(`UPDATE platform_admin_requests SET reviewed_at=now()-make_interval(hours=>$2::int) WHERE id=$1`, [id, config.ADMIN_APPROVAL_TTL_HOURS + 1]);
    detail = await sec2.call('GET', `/requests/${id}`);
    const expired = await sec2.call('POST', `/requests/${id}/execute`, { expectedVersion: detail.body.version });
    assert.equal(expired.status, 409); assert.equal(expired.body.code, 'REQUEST_APPROVAL_EXPIRED');
    assert.equal((await adminOwner.query('SELECT count(*)::int AS n FROM platform_admin_integration_commands WHERE admin_request_id=$1', [id])).rows[0].n, 0);
    await guardOff('UPDATE platform_admin_requests SET reviewed_at=now() WHERE id=$1', [id]);
    // Aprobador desactivado entre la aprobación y la ejecución.
    await adminOwner.query("UPDATE platform_admin_users SET status='DISABLED' WHERE id=$1", [approverAdmin.id]);
    try {
      detail = await sec2.call('GET', `/requests/${id}`);
      const inactive = await sec2.call('POST', `/requests/${id}/execute`, { expectedVersion: detail.body.version });
      assert.equal(inactive.status, 409); assert.equal(inactive.body.code, 'REQUEST_APPROVER_INACTIVE');
    } finally { await adminOwner.query("UPDATE platform_admin_users SET status='ACTIVE' WHERE id=$1", [approverAdmin.id]); }
    assert.equal((await owner.query('SELECT invalidated_at FROM password_recovery_tokens WHERE id=$1', [live.tokenId])).rows[0].invalidated_at, null);
    // Ejecución válida y su repetición sin segundo efecto.
    detail = await sec2.call('GET', `/requests/${id}`);
    const executed = await sec2.call('POST', `/requests/${id}/execute`, { expectedVersion: detail.body.version });
    assert.equal(executed.status, 200, JSON.stringify(executed.body));
    assert.equal(executed.body.result.recoveryLinksInvalidated, 1);
    const token = (await owner.query('SELECT invalidated_reason FROM password_recovery_tokens WHERE id=$1', [live.tokenId])).rows[0];
    assert.equal(token.invalidated_reason, 'MFA_PLATFORM_RESET');
    const authVersion = (await owner.query('SELECT auth_version FROM users WHERE id=$1', [beta.memberId])).rows[0].auth_version;
    assert.equal((await sec2.call('POST', `/requests/${id}/execute`, { expectedVersion: detail.body.version })).status, 403, 'terminal: sin segundo efecto');
    assert.equal((await owner.query('SELECT auth_version FROM users WHERE id=$1', [beta.memberId])).rows[0].auth_version, authVersion);
    assert.equal((await adminOwner.query("SELECT count(*)::int AS n FROM platform_admin_audit_log WHERE target_id=$1 AND action='ADMIN_REQUEST_EXECUTED' AND outcome='SUCCESS'", [id])).rows[0].n, 1);
    assert.equal(await financialFingerprint(beta.tenantId), fingerprint, 'la recuperación de credenciales no altera datos financieros');
  });

  await t.test('segregación: un rol concedido por el solicitante no sirve para verificar ni aprobar su solicitud', async () => {
    const dual = await seedAdmin('dual', ['SUPERADMIN', 'SECURITY_ADMIN']);
    const proxy = await seedAdmin('proxy', []);
    await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_by,granted_via,grant_reason)
      VALUES($1,'SECURITY_ADMIN',$2,'ADMIN_PANEL','Concedido por el solicitante')`, [proxy.id, dual.id]);
    const sd = new Session(dual, boundaryBase); await sd.login();
    const sp = new Session(proxy, boundaryBase); await sp.login();
    const created = await sd.call('POST', '/requests', { type: 'USER_ACCESS_UNLOCK', targetUserId: alpha.ownerId, payload: {},
      reason: 'Prueba de cómplice creado por el solicitante', idempotencyKey: `grant-${randomUUID()}` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const detail = await sp.call('GET', `/requests/${created.body.id}`);
    const approve = await sp.call('POST', `/requests/${created.body.id}/transition`, { action: 'APPROVE', expectedVersion: detail.body.version, note: 'Aprobación del cómplice' });
    assert.equal(approve.status, 409); assert.equal(approve.body.code, 'ADMIN_GRANT_SEGREGATION');
    const mfa = await sd.call('POST', '/requests', { type: 'USER_MFA_RESET', targetUserId: alpha.ownerId, payload: {},
      reason: 'Prueba de verificación por cómplice', idempotencyKey: `grant-${randomUUID()}` });
    assert.equal(mfa.status, 200, JSON.stringify(mfa.body));
    const mfaDetail = await sp.call('GET', `/requests/${mfa.body.id}`);
    const verify = await sp.call('POST', `/requests/${mfa.body.id}/transition`, { action: 'VERIFY_IDENTITY', expectedVersion: mfaDetail.body.version,
      identityVerification: { method: 'CALLBACK_REGISTERED_PHONE', reference: 'Llamada del cómplice' } });
    assert.equal(verify.status, 409); assert.equal(verify.body.code, 'ADMIN_GRANT_SEGREGATION');
    for (const requestId of [created.body.id, mfa.body.id]) {
      const current = await sd.call('GET', `/requests/${requestId}`);
      assert.equal((await sd.call('POST', `/requests/${requestId}/transition`, { action: 'CANCEL', expectedVersion: current.body.version, note: 'Fin de la prueba' })).status, 200);
    }
  });

  await t.test('cambio de roles: quien solicitó y luego recibe un rol aprobador no aprueba ni ejecuta su solicitud', async () => {
    const climber = await seedAdmin('climber', ['SUPPORT_OPERATOR']);
    const reviewerAdmin = await seedAdmin('reviewer', ['SECURITY_ADMIN']);
    const sc = new Session(climber, boundaryBase); await sc.login();
    const reviewer = new Session(reviewerAdmin, boundaryBase); await reviewer.login();
    const created = await sc.call('POST', '/requests', { type: 'USER_ACCESS_UNLOCK', targetUserId: beta.ownerId, payload: {},
      reason: 'Solicitud anterior al cambio de rol', idempotencyKey: `climb-${randomUUID()}` });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const id = created.body.id as string;
    // Otro superadministrador le concede después un rol que aprueba y ejecuta este tipo.
    await adminOwner.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_by,granted_via,grant_reason)
      VALUES($1,'SECURITY_ADMIN',$2,'ADMIN_PANEL','Ascenso posterior a la solicitud')`, [climber.id, superA.id]);
    await sc.login();
    let detail = await sc.call('GET', `/requests/${id}`);
    assert.equal(detail.body.capabilities.canReview, false);
    const own = await sc.call('POST', `/requests/${id}/transition`, { action: 'APPROVE', expectedVersion: detail.body.version, note: 'Autoaprobación tras el ascenso' });
    assert.equal(own.status, 403);
    const approved = await reviewer.call('POST', `/requests/${id}/transition`, { action: 'APPROVE', expectedVersion: detail.body.version, note: 'Revisión independiente' });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    detail = await sc.call('GET', `/requests/${id}`);
    assert.equal(detail.body.capabilities.canExecute, false);
    await sc.reauth();
    assert.equal((await sc.call('POST', `/requests/${id}/execute`, { expectedVersion: detail.body.version })).status, 403, 'el solicitante no ejecuta');
    assert.equal((await adminOwner.query('SELECT count(*)::int AS n FROM platform_admin_integration_commands WHERE admin_request_id=$1', [id])).rows[0].n, 0);
    assert.equal((await reviewer.call('POST', `/requests/${id}/transition`, { action: 'CANCEL', expectedVersion: detail.body.version, note: 'Fin de la prueba' })).status, 200);
  });

  await t.test('bitácora: consulta paginada y cierre de sesión', async () => {
    const log = await aud.call('GET', '/audit?limit=20&action=ADMIN_REQUEST');
    assert.equal(log.status, 200); assert.ok(log.body.total >= 5);
    const internal = await aud.call('GET', '/audit?source=INTERNAL_PLATFORM&limit=5');
    assert.equal(internal.status, 200);
    assert.equal((await aud.call('POST', '/auth/logout')).status, 204);
    assert.equal((await aud.call('GET', '/audit')).status, 401);
  });
});
