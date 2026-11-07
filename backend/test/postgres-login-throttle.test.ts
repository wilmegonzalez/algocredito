import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/* Límite por cuenta en el inicio de sesión real, con DPoP y PostgreSQL. */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: el inicio de sesión frena la fuerza bruta por cuenta', { skip: !enabled }, async (t) => {
  const { createApp } = await import('../src/app.js');
  const { pool } = await import('../src/core/database/database.js');
  const { failedLoginThrottle } = await import('../src/modules/auth/login-throttle.js');
  const pgModule = await import('pg');
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL
    ? new pgModule.default.Pool({ connectionString: process.env.SECURITY_SWEEP_ADMIN_URL }) : pool;
  const setup = await admin.connect();
  let f!: CashFixture;
  const password = `Clave-${randomUUID()}`;
  let email = '';
  let otherEmail = '';
  try {
    f = await seedCashTenant(setup, { label: 'Límite de acceso' });
    await setup.query('UPDATE users SET password_hash=$2 WHERE id=$1', [f.ownerId, await bcrypt.hash(password, 10)]);
    email = (await setup.query('SELECT email FROM users WHERE id=$1', [f.ownerId])).rows[0].email.toLowerCase();
    otherEmail = (await setup.query('SELECT email FROM users WHERE id=$1', [f.officerId])).rows[0].email.toLowerCase();
  } finally { setup.release(); }

  const server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y, kty, crv } = keys.publicKey.export({ format: 'jwk' }) as Record<string, string>;
  const publicJwk = { kty, crv, x, y };
  const login = async (identifier: string, secret: string) => {
    const url = `${base}/auth/login`;
    const proof = jwt.sign({ htm: 'POST', htu: url, iat: Math.floor(Date.now() / 1000), jti: randomUUID() }, keys.privateKey,
      { algorithm: 'ES256', header: { typ: 'dpop+jwt', alg: 'ES256', jwk: publicJwk } });
    const response = await fetch(url, { method: 'POST', headers: { DPoP: proof, 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, password: secret, dpopPublicJwk: publicJwk }) });
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() as Record<string, unknown> };
  };
  const reach = (identifier: string) => { for (let i = 0; i < 30; i += 1) failedLoginThrottle.recordFailure(identifier); };

  try {
    await t.test('al superar el umbral, ni la contraseña correcta entra', async () => {
      assert.equal((await login(email, 'incorrecta-1')).status, 401);
      reach(email);
      const blocked = await login(email, password);
      assert.equal(blocked.status, 429);
      assert.ok(Number(blocked.retryAfter) > 0);
      assert.equal(blocked.body.accessToken, undefined);
    });

    await t.test('una cuenta inexistente responde exactamente igual', async () => {
      const unknown = `nadie-${randomUUID()}@example.test`;
      assert.deepEqual((await login(unknown, 'x')).body, { message: 'Credenciales inválidas.' });
      reach(unknown);
      const blocked = await login(unknown, 'x');
      assert.equal(blocked.status, 429);
      assert.deepEqual(blocked.body, (await login(email, password)).body);
    });

    await t.test('otra cuenta desde la misma dirección no se ve afectada', async () => {
      assert.equal((await login(otherEmail, 'incorrecta-2')).status, 401);
    });

    await t.test('el acceso correcto limpia los fallos', async () => {
      failedLoginThrottle.clear(email);
      failedLoginThrottle.recordFailure(email);
      assert.notEqual((await login(email, password)).status, 401);
      for (let i = 0; i < 29; i += 1) failedLoginThrottle.recordFailure(email);
      assert.equal(failedLoginThrottle.retryAfterSeconds(email), 0);
    });
  } finally {
    failedLoginThrottle.clear(email);
    server.close();
    const cleanup = await admin.connect();
    try { await purgeTenant(cleanup, f.tenantId).catch(() => undefined); } finally { cleanup.release(); }
    if (admin !== pool) await admin.end();
  }
});
