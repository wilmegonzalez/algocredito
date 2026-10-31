import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { createAuthSessionRecord } from '../src/modules/auth/auth-session.service.js';
import { issueToken } from '../src/modules/auth/auth-flow.service.js';
import { jwkThumbprint, type DpopPublicJwk } from '../src/modules/auth/dpop.service.js';
import { recoveryTokenHash } from '../src/modules/auth/password-recovery.service.js';
import type { SessionUser } from '../src/shared/types.js';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { createTestCertificate, startTlsSmtpServer, trustTestCertificate, type TlsSmtpServer } from './helpers/tls-smtp-server.js';

/**
 * Recuperación pública de contraseña de extremo a extremo: API Express real,
 * PostgreSQL desechable, DPoP real y un servidor SMTP TLS local con
 * certificado efímero. Ningún correo sale de loopback ni usa cuentas reales.
 */
const ORIGIN = 'http://localhost:4200';
const TOKEN_IN_LINK = /\/recuperar-contrasena#token=([A-Za-z0-9_-]{43})/;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(probe: () => Promise<T | null | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('Tiempo de espera agotado.');
    await sleep(50);
  }
}

test('PostgreSQL: recuperación pública de contraseña por correo', { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1', 'solo en una base desechable');
  const certificate = createTestCertificate();
  trustTestCertificate(certificate.cert);
  const smtp: TlsSmtpServer = await startTlsSmtpServer(certificate);
  const mailEnv = {
    PLATFORM_MAIL_MODE: 'smtp', PLATFORM_SMTP_HOST: 'localhost', PLATFORM_SMTP_PORT: String(smtp.port),
    PLATFORM_SMTP_SECURE: 'true', PLATFORM_SMTP_FROM_EMAIL: 'seguridad@prueba.local'
  };
  const previousEnv = Object.fromEntries(Object.keys(mailEnv).map((name) => [name, process.env[name]]));
  Object.assign(process.env, mailEnv);

  // Nada de lo que el proceso escriba en sus registros puede contener un token.
  const logged: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalError = console.error;
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
    logged.push(String(chunk));
    return originalWrite(chunk, ...rest);
  }) as typeof process.stdout.write;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); originalError(...args); };

  const setup = await pool.connect();
  const alpha = await seedCashTenant(setup, { label: 'RecoveryAlpha' });
  const beta = await seedCashTenant(setup, { label: 'RecoveryBeta' });
  setup.release();
  const fixtures: CashFixture[] = [alpha, beta];
  const asTenant = (tenantId: string, sql: string, values: unknown[] = []) => withTenant(tenantId, (client) => client.query(sql, values));
  const email = async (userId: string) => (await pool.query('SELECT email,username FROM users WHERE id=$1', [userId])).rows[0] as { email: string; username: string };

  // alpha.officer pertenece también a beta, cuya política es más estricta.
  const betaOfficerRole = (await asTenant(beta.tenantId, `SELECT role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2`, [beta.tenantId, beta.officerId])).rows[0].role_id;
  await asTenant(beta.tenantId, `INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)`, [beta.tenantId, alpha.officerId, betaOfficerRole]);
  await pool.query('UPDATE organizations SET password_min_length=16 WHERE id=$1', [beta.tenantId]);

  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  t.after(async () => {
    process.stdout.write = originalWrite; console.error = originalError;
    for (const [name, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await smtp.close(); certificate.cleanup();
    const cleanup = await pool.connect();
    try {
      for (const fixture of fixtures) await purgeTenant(cleanup, fixture.tenantId);
      const users = fixtures.flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId]);
      // Los tokens son append-only incluso para el dueño; en esta base desechable se retira la guarda solo para limpiar.
      await cleanup.query('BEGIN');
      await cleanup.query('ALTER TABLE password_recovery_tokens DISABLE TRIGGER password_recovery_token_guard_178');
      await cleanup.query('DELETE FROM password_recovery_tokens WHERE user_id=ANY($1::uuid[])', [users]);
      await cleanup.query('ALTER TABLE password_recovery_tokens ENABLE TRIGGER password_recovery_token_guard_178');
      await cleanup.query('COMMIT');
      await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [users]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers };
  };
  const tokensOf = async (userId: string) => (await pool.query(`SELECT id,token_hash,used_at,invalidated_at,invalidated_reason,delivery_status,initiated_by
    FROM password_recovery_tokens WHERE user_id=$1 ORDER BY created_at`, [userId])).rows;
  const linkFor = async (userId: string, after: number) => {
    const address = (await email(userId)).email;
    const mail = await until(async () => smtp.mails.slice(after).find((item) => item.to.includes(address)));
    const token = TOKEN_IN_LINK.exec(mail.text)?.[1];
    assert.ok(token, 'el correo contiene el enlace');
    assert.ok(mail.html?.includes(`#token=${token}`), 'la versión HTML contiene el mismo enlace');
    return { token: token!, mail };
  };
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicJwk = keys.publicKey.export({ format: 'jwk' }) as DpopPublicJwk;
  const login = async (identifier: string, password: string) => {
    const url = `${base}/auth/login`;
    const proof = jwt.sign({ htm: 'POST', htu: url, iat: Math.floor(Date.now() / 1000), jti: randomUUID() }, keys.privateKey,
      { algorithm: 'ES256', header: { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk } });
    const response = await fetch(url, { method: 'POST', headers: { Origin: ORIGIN, DPoP: proof, 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password, dpopPublicJwk: publicJwk }) });
    return { status: response.status, body: await response.json() };
  };
  /** Sesión principal real con DPoP para comprobar que el cambio la invalida. */
  const openSession = async (fixture: CashFixture, userId: string) => {
    const membership = (await asTenant(fixture.tenantId, 'SELECT id,role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2', [fixture.tenantId, userId])).rows[0];
    const authVersion = (await pool.query('SELECT auth_version FROM users WHERE id=$1', [userId])).rows[0].auth_version;
    const session = await withTenant(fixture.tenantId, (client) => createAuthSessionRecord(client, {
      tenantId: fixture.tenantId, userId, membershipId: membership.id, authVersion, expiresAt: new Date(Date.now() + 3_600_000), publicJwk
    }));
    const identity = await email(userId);
    const auth: SessionUser = { tenantId: fixture.tenantId, userId, membershipId: membership.id, sessionId: session.id,
      role: 'OWNER', roleId: membership.role_id, roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'], authVersion,
      requiresPasswordChange: false, username: identity.username, email: identity.email, sessionDurationMinutes: 60, cnf: { jkt: jwkThumbprint(publicJwk) } };
    const accessToken = issueToken(auth, 300);
    return {
      id: session.id,
      get: async () => {
        const url = `${base}/auth/session`;
        const nonce = (await asTenant(fixture.tenantId, 'SELECT dpop_nonce FROM auth_sessions WHERE id=$1', [session.id])).rows[0].dpop_nonce;
        const proof = jwt.sign({ htm: 'GET', htu: url, iat: Math.floor(Date.now() / 1000), jti: randomUUID(), nonce,
          ath: createHash('sha256').update(accessToken).digest('base64url') }, keys.privateKey,
          { algorithm: 'ES256', header: { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk } });
        const response = await fetch(url, { headers: { Origin: ORIGIN, Authorization: `DPoP ${accessToken}`, DPoP: proof } });
        await response.arrayBuffer();
        return response.status;
      }
    };
  };

  const ownerPassword = `Anterior-${randomUUID()}`;
  await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [alpha.ownerId, await bcrypt.hash(ownerPassword, 10)]);
  const tokenUnknown = randomBytes(32).toString('base64url');

  await t.test('correo registrado e inexistente reciben la misma respuesta, sin esperar al SMTP', async () => {
    smtp.greetingDelayMs = 800;
    const before = smtp.mails.length;
    const started = Date.now();
    const known = await post('/auth/password-recovery', { email: ` ${(await email(alpha.ownerId)).email.toUpperCase()} ` });
    const knownMs = Date.now() - started;
    const unknown = await post('/auth/password-recovery', { email: `nadie-${randomUUID()}@prueba.local` });
    assert.equal(known.status, 202); assert.equal(unknown.status, 202);
    assert.deepEqual(known.body, unknown.body);
    assert.ok(knownMs < 600, `la respuesta no espera la entrega (${knownMs} ms)`);
    assert.equal(known.headers.get('cache-control'), 'no-store');
    assert.equal(known.headers.get('referrer-policy'), 'no-referrer');
    const { token, mail } = await linkFor(alpha.ownerId, before);
    smtp.greetingDelayMs = 0;
    assert.ok(mail.text.startsWith('Hola Propietario'));
    assert.match(mail.text, /^http:\/\/localhost:4200\/recuperar-contrasena#token=/m, 'origen canónico configurado');
    assert.doesNotMatch(mail.raw, new RegExp(ownerPassword));
    const rows = await tokensOf(alpha.ownerId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].token_hash, recoveryTokenHash(token), 'solo se guarda el hash');
    assert.notEqual(rows[0].token_hash, token);
    await until(async () => (await tokensOf(alpha.ownerId))[0].delivery_status === 'SENT');
    // Una sola entrega; el correo inexistente no produjo ninguna.
    await sleep(300);
    assert.equal(smtp.mails.length, before + 1);
    const audit = await until(async () => (await asTenant(alpha.tenantId, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND user_id=$2
      AND action='PASSWORD_RECOVERY_REQUESTED'`, [alpha.tenantId, alpha.ownerId])).rows[0]);
    assert.equal(audit.metadata.delivery, 'SENT');
    assert.ok(!JSON.stringify(audit.metadata).includes(token), 'la auditoría no contiene el token');
  });

  await t.test('enlace válido, manipulado, reemplazado, vencido y usado; cambio que invalida sesiones y la contraseña anterior', async () => {
    const session = await openSession(alpha, alpha.ownerId);
    assert.equal(await session.get(), 200);
    const before = smtp.mails.length;
    await post('/auth/password-recovery', { email: (await email(alpha.ownerId)).email });
    const { token } = await linkFor(alpha.ownerId, before);
    const rows = await tokensOf(alpha.ownerId);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].invalidated_reason, 'SUPERSEDED', 'el enlace anterior deja de valer');
    assert.equal(rows.filter((row) => !row.used_at && !row.invalidated_at).length, 1);

    const verified = await post('/auth/password-recovery/verify', { token });
    assert.equal(verified.status, 200);
    assert.equal(verified.body.passwordPolicy.minimumLength, 12);
    assert.ok(new Date(verified.body.expiresAt).getTime() > Date.now() + 25 * 60_000, 'vigencia de 30 minutos');
    assert.equal((await post('/auth/password-recovery/verify', { token: tokenUnknown })).body.code, 'RECOVERY_TOKEN_INVALID');
    const tampered = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    assert.equal((await post('/auth/password-recovery/complete', { token: tampered, password: 'Contrasena-Nueva-2026!' })).body.code, 'RECOVERY_TOKEN_INVALID');
    assert.equal((await post('/auth/password-recovery/verify', { token: 'corto' })).status, 400);

    const weak = await post('/auth/password-recovery/complete', { token, password: 'corta' });
    assert.equal(weak.status, 422); assert.equal(weak.body.code, 'PASSWORD_POLICY');
    assert.equal((await post('/auth/password-recovery/verify', { token })).status, 200, 'un rechazo de política no consume el enlace');

    const newPassword = `Nueva-Clave-${randomUUID().slice(0, 8)}-9!`;
    const authBefore = (await pool.query('SELECT auth_version FROM users WHERE id=$1', [alpha.ownerId])).rows[0].auth_version;
    const doneMails = smtp.mails.length;
    // Dos envíos simultáneos del mismo enlace: solo uno cambia la contraseña.
    const [first, second] = await Promise.all([
      post('/auth/password-recovery/complete', { token, password: newPassword }),
      post('/auth/password-recovery/complete', { token, password: `${newPassword}x` })
    ]);
    const statuses = [first.status, second.status].sort();
    assert.deepEqual(statuses, [204, 400]);
    assert.equal([first, second].find((item) => item.status === 400)!.body.code, 'RECOVERY_TOKEN_USED');
    const winner = first.status === 204 ? newPassword : `${newPassword}x`;
    const user = (await pool.query('SELECT auth_version,password_hash,must_change_password FROM users WHERE id=$1', [alpha.ownerId])).rows[0];
    assert.equal(user.auth_version, authBefore + 1);
    assert.equal(await bcrypt.compare(winner, user.password_hash), true);
    assert.equal((await post('/auth/password-recovery/verify', { token })).body.code, 'RECOVERY_TOKEN_USED');

    assert.equal(await session.get(), 401, 'la sesión anterior ya no autoriza');
    const revoked = (await asTenant(alpha.tenantId, 'SELECT revoked_reason FROM auth_sessions WHERE id=$1', [session.id])).rows[0];
    assert.equal(revoked.revoked_reason, 'PASSWORD_RECOVERED');
    const identity = await email(alpha.ownerId);
    assert.equal((await login(identity.username, ownerPassword)).status, 401, 'la contraseña anterior deja de valer');
    const fresh = await login(identity.username, winner);
    assert.equal(fresh.status, 200); assert.ok(fresh.body.accessToken || fresh.body.requiresMfa);
    const notice = await until(async () => smtp.mails.slice(doneMails).find((item) => item.to.includes(identity.email)));
    assert.match(notice.subject, /tu contraseña fue cambiada/);
    assert.doesNotMatch(notice.raw, new RegExp(winner));
    assert.equal((await asTenant(alpha.tenantId, `SELECT count(*)::int AS n FROM security_notifications WHERE tenant_id=$1 AND user_id=$2 AND type='PASSWORD_RECOVERED'`,
      [alpha.tenantId, alpha.ownerId])).rows[0].n, 1);
    // Aislamiento: beta no registra nada del titular de alpha.
    assert.equal((await asTenant(beta.tenantId, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND user_id=$2`, [beta.tenantId, alpha.ownerId])).rows[0].n, 0);

    // Un enlace vencido se informa como tal y no cambia nada.
    const expired = randomBytes(32).toString('base64url');
    await pool.query(`INSERT INTO password_recovery_tokens(user_id,token_hash,initiated_by,created_at,expires_at)
      VALUES($1,$2,'SELF',now()-interval '2 hours',now()-interval '90 minutes')`, [alpha.ownerId, recoveryTokenHash(expired)]);
    assert.equal((await post('/auth/password-recovery/verify', { token: expired })).body.code, 'RECOVERY_TOKEN_EXPIRED');
    assert.equal((await post('/auth/password-recovery/complete', { token: expired, password: 'Otra-Clave-Valida-2026!' })).body.code, 'RECOVERY_TOKEN_EXPIRED');
    assert.equal(await bcrypt.compare(winner, (await pool.query('SELECT password_hash FROM users WHERE id=$1', [alpha.ownerId])).rows[0].password_hash), true);
  });

  await t.test('usuario con varias empresas: política más estricta, sesiones y avisos en todas', async () => {
    const alphaSession = await openSession(alpha, alpha.officerId);
    const betaSession = await openSession(beta, alpha.officerId);
    const before = smtp.mails.length;
    await post('/auth/password-recovery', { email: (await email(alpha.officerId)).email });
    const { token } = await linkFor(alpha.officerId, before);
    const verified = await post('/auth/password-recovery/verify', { token });
    assert.equal(verified.body.passwordPolicy.minimumLength, 16);
    assert.equal((await post('/auth/password-recovery/complete', { token, password: 'Corta-Valida-1!' })).status, 422);
    assert.equal((await post('/auth/password-recovery/complete', { token, password: 'Suficientemente-Larga-2026!' })).status, 204);
    assert.equal(await alphaSession.get(), 401);
    assert.equal(await betaSession.get(), 401);
    for (const fixture of [alpha, beta]) {
      const audits = (await asTenant(fixture.tenantId, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND user_id=$2 AND action LIKE 'PASSWORD_RECOVERY_%'`,
        [fixture.tenantId, alpha.officerId])).rows.map((row) => row.action).sort();
      assert.deepEqual(audits, ['PASSWORD_RECOVERY_COMPLETED', 'PASSWORD_RECOVERY_REQUESTED']);
    }
  });

  await t.test('MFA sigue siendo obligatorio después de recuperar la contraseña', async () => {
    await pool.query('UPDATE organizations SET require_mfa_for_all_users=true WHERE id=$1', [beta.tenantId]);
    const before = smtp.mails.length;
    await post('/auth/password-recovery', { email: (await email(beta.ownerId)).email });
    const { token } = await linkFor(beta.ownerId, before);
    const password = 'Clave-Recuperada-Con-MFA-2026!';
    assert.equal((await post('/auth/password-recovery/complete', { token, password })).status, 204);
    const result = await login((await email(beta.ownerId)).username, password);
    assert.equal(result.status, 200);
    assert.equal(result.body.requiresMfa, true, 'la recuperación no omite el segundo factor');
    assert.equal(result.body.accessToken, undefined);
    const membership = (await asTenant(beta.tenantId, 'SELECT mfa_enabled FROM memberships WHERE tenant_id=$1 AND user_id=$2', [beta.tenantId, beta.ownerId])).rows[0];
    assert.equal(membership.mfa_enabled, false, 'no se crean ni modifican factores');
  });

  await t.test('cuenta deshabilitada: no recibe enlace y un enlace previo deja de valer', async () => {
    const before = smtp.mails.length;
    await post('/auth/password-recovery', { email: (await email(alpha.cashierId)).email });
    const { token } = await linkFor(alpha.cashierId, before);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [alpha.cashierId]);
    assert.equal((await post('/auth/password-recovery/verify', { token })).body.code, 'RECOVERY_TOKEN_INVALID');
    assert.equal((await post('/auth/password-recovery/complete', { token, password: 'Cuenta-Inactiva-2026!' })).body.code, 'RECOVERY_TOKEN_INVALID');
    const response = await post('/auth/password-recovery', { email: (await email(alpha.cashierId)).email });
    assert.equal(response.status, 202);
    await sleep(500);
    assert.equal((await tokensOf(alpha.cashierId)).length, 1, 'no se emite un enlace nuevo');
    assert.equal(smtp.mails.length, before + 1);
  });

  await t.test('solicitudes simultáneas se serializan y el tope por cuenta limita el correo', async () => {
    const target = await email(beta.officerId);
    const before = smtp.mails.length;
    await Promise.all([post('/auth/password-recovery', { email: target.email }), post('/auth/password-recovery', { email: target.email })]);
    await until(async () => (await tokensOf(beta.officerId)).length === 2);
    assert.equal((await tokensOf(beta.officerId)).filter((row) => !row.used_at && !row.invalidated_at).length, 1, 'un solo enlace activo');
    for (let n = 0; n < 3; n += 1) assert.equal((await post('/auth/password-recovery', { email: target.email })).status, 202);
    await sleep(800);
    assert.equal((await tokensOf(beta.officerId)).length, 3, 'máximo tres enlaces por hora');
    await until(async () => smtp.mails.length - before === 3);
  });

  await t.test('un fallo SMTP no se registra como entrega exitosa', async () => {
    process.env.PLATFORM_SMTP_PORT = '1';
    try {
      assert.equal((await post('/auth/password-recovery', { email: (await email(beta.cashierId)).email })).status, 202);
      await until(async () => (await tokensOf(beta.cashierId))[0]?.delivery_status === 'FAILED');
      const audit = await until(async () => (await asTenant(beta.tenantId, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND user_id=$2
        AND action='PASSWORD_RECOVERY_REQUESTED'`, [beta.tenantId, beta.cashierId])).rows[0]);
      assert.equal(audit.metadata.delivery, 'FAILED');
    } finally { process.env.PLATFORM_SMTP_PORT = String(smtp.port); }
  });

  await t.test('el tope por dirección IP frena el abuso entre cuentas', async () => {
    const existing = Number((await pool.query(`SELECT count(*) FROM password_recovery_tokens WHERE request_ip='127.0.0.1'
      AND created_at>now()-interval '1 hour'`)).rows[0].count);
    for (let n = existing; n < 10; n += 1) {
      await pool.query(`INSERT INTO password_recovery_tokens(user_id,token_hash,initiated_by,expires_at,request_ip)
        VALUES($1,$2,'SELF',now()+interval '30 minutes','127.0.0.1')`, [beta.cashierId, createHash('sha256').update(randomUUID()).digest('hex')]);
    }
    const target = await email(alpha.officerId);
    const count = (await tokensOf(alpha.officerId)).length;
    assert.equal((await post('/auth/password-recovery', { email: target.email })).status, 202);
    await sleep(600);
    assert.equal((await tokensOf(alpha.officerId)).length, count);
  });

  await t.test('el limitador de autenticación responde 429 ante intentos masivos', async () => {
    let limited = null;
    for (let n = 0; n < 60 && !limited; n += 1) {
      const response = await post('/auth/password-recovery/verify', { token: randomBytes(32).toString('base64url') });
      if (response.status === 429) limited = response;
      else assert.equal(response.status, 400);
    }
    assert.ok(limited, 'se alcanzó el límite');
    assert.ok(Number(limited!.headers.get('retry-after')) > 0);
  });

  await t.test('ningún registro del proceso contiene un token emitido', async () => {
    const issued = smtp.mails.map((mail) => TOKEN_IN_LINK.exec(mail.text)?.[1]).filter(Boolean) as string[];
    assert.ok(issued.length >= 5);
    const output = logged.join('\n');
    for (const token of issued) assert.equal(output.includes(token), false);
  });
});
