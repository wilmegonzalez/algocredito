import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test, { after } from 'node:test';
import bcrypt from 'bcryptjs';
import express from 'express';
import * as OTPAuth from 'otpauth';
import pg, { type PoolClient } from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';
import { closeDatabase } from '../src/core/database/database.js';
import { errorHandler } from '../src/core/http/error.middleware.js';
import { financialOperationsRouter } from '../src/modules/financial-operations/financial-operations.routes.js';
import { encryptMfaSecret } from '../src/modules/mfa/mfa-crypto.service.js';

/*
 * Revertir un desembolso exige permiso propio (`financial.disbursements.reverse`)
 * y reautenticación, como declaran el catálogo de transiciones y el manual
 * operativo. La reautenticación reutiliza la verificación de MFA para acciones
 * sensibles (contraseña y, con MFA activo, TOTP fresco). Se prueba sobre la
 * ruta real con PostgreSQL; el servicio del reverso no cambia y lo cubren sus
 * suites financieras.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const { Pool } = pg;
const databaseUrl = new URL(connectionString);
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

after(async () => { await closeDatabase(); });

const PASSWORD = 'Clave-de-prueba-2026';
const REVERSE_PERMISSIONS = ['loans.view', 'loans.disburse', 'financial.disbursements.reverse'];

interface Fixture {
  tenantId: string;
  otherTenantId: string;
  reverserId: string;
  mfaUserId: string;
  mfaMembershipId: string;
  viewerId: string;
  otp: OTPAuth.TOTP;
}

async function createFixture(client: PoolClient): Promise<Fixture> {
  const tenantId = randomUUID();
  const otherTenantId = randomUUID();
  const reverserId = randomUUID();
  const mfaUserId = randomUUID();
  const viewerId = randomUUID();
  const mfaMembershipId = randomUUID();
  const reverseRole = randomUUID();
  const viewerRole = randomUUID();
  const suffix = randomUUID().slice(0, 8);
  const hash = await bcrypt.hash(PASSWORD, 10);
  for (const [id, slug] of [[tenantId, 'a'], [otherTenantId, 'b']]) {
    await client.query(
      `INSERT INTO organizations (id, name, slug, currency, timezone)
       VALUES ($1, 'Reverso con reautenticación', $2, 'DOP', 'America/Santo_Domingo')`,
      [id, `reversal-reauth-${slug}-${suffix}`]
    );
  }
  for (const [id, name] of [[reverserId, 'reverser'], [mfaUserId, 'mfa'], [viewerId, 'viewer']]) {
    await client.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, name, `${name}-${suffix}`, `${name}-${suffix}@example.test`, hash]
    );
  }
  await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
  await client.query(
    `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
     VALUES ($1, $2, 'REVERSER', 'Reversos', $3::text[], false, false),
            ($4, $2, 'VIEWER_ONLY', 'Consulta', ARRAY['loans.view','loans.disburse']::text[], false, false)`,
    [reverseRole, tenantId, REVERSE_PERMISSIONS, viewerRole]
  );
  await client.query(
    `INSERT INTO memberships (tenant_id, user_id, role, role_id)
     VALUES ($1, $2, 'CUSTOM', $3), ($1, $4, 'CUSTOM', $5)`,
    [tenantId, reverserId, reverseRole, viewerId, viewerRole]
  );
  const otp = new OTPAuth.TOTP({ secret: new OTPAuth.Secret({ size: 20 }), digits: 6, period: 30 });
  const secret = encryptMfaSecret(otp.secret.base32);
  await client.query(
    `INSERT INTO memberships (id, tenant_id, user_id, role, role_id, mfa_enabled,
       mfa_secret_ciphertext, mfa_secret_iv, mfa_secret_auth_tag, mfa_key_version)
     VALUES ($1, $2, $3, 'CUSTOM', $4, true, $5, $6, $7, $8)`,
    [mfaMembershipId, tenantId, mfaUserId, reverseRole,
      secret.ciphertext, secret.iv, secret.authTag, secret.keyVersion]
  );
  return { tenantId, otherTenantId, reverserId, mfaUserId, mfaMembershipId, viewerId, otp };
}

type Who = 'reverser' | 'mfa' | 'viewer' | 'reverser-other-tenant';

async function withApi(
  f: Fixture,
  run: (call: (who: Who, body: Record<string, unknown>) => Promise<{ status: number; body: any }>) => Promise<void>
) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = String(req.headers['x-test-user']) as Who;
    const userId = who === 'mfa' ? f.mfaUserId : who === 'viewer' ? f.viewerId : f.reverserId;
    const tenantId = who === 'reverser-other-tenant' ? f.otherTenantId : f.tenantId;
    Object.assign(req, {
      auth: {
        userId, tenantId, membershipId: randomUUID(), sessionId: randomUUID(),
        role: 'CUSTOM', roleId: randomUUID(), roleCode: 'REVERSER', roleName: 'Reversos',
        permissions: who === 'viewer' ? ['loans.view', 'loans.disburse'] : REVERSE_PERMISSIONS,
        authVersion: 1, requiresPasswordChange: false, email: 'actor@example.test',
        sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
      }
    });
    next();
  });
  app.use('/api', financialOperationsRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    await run(async (who, body) => {
      const response = await fetch(
        `http://127.0.0.1:${address.port}/api/disbursements/${randomUUID()}/reverse`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-test-user': who },
          body: JSON.stringify(body)
        }
      );
      return { status: response.status, body: await response.json() };
    });
  } finally {
    server.close();
    await once(server, 'close');
  }
}

test('PostgreSQL: revertir un desembolso exige permiso propio y reautenticación', async (t) => {
  if (!enabled) return t.skip('RUN_POSTGRES_TESTS=1 para ejecutar');
  const pool = new Pool(poolOptions);
  const client = await pool.connect();
  let f: Fixture | undefined;
  const reason = 'Cliente desistió del préstamo';
  try {
    f = await createFixture(client);
    const fixture = f;
    await withApi(fixture, async (call) => {
      await t.test('sin el permiso de reverso: 403 antes de pedir credenciales', async () => {
        const result = await call('viewer', { reason, password: PASSWORD });
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.notEqual(result.body.code, 'REAUTHENTICATION_REQUIRED');
      });

      await t.test('con permiso y sin credenciales: pide reautenticación (403, no 401)', async () => {
        const result = await call('reverser', { reason });
        assert.equal(result.status, 403, JSON.stringify(result.body));
        assert.equal(result.body.code, 'REAUTHENTICATION_REQUIRED');
      });

      await t.test('contraseña incorrecta: 401 REAUTHENTICATION_FAILED, la operación no corre', async () => {
        const result = await call('reverser', { reason, password: 'otra-clave' });
        assert.equal(result.status, 401, JSON.stringify(result.body));
        assert.equal(result.body.code, 'REAUTHENTICATION_FAILED');
      });

      await t.test('credenciales válidas: llega al servicio con su contrato intacto', async () => {
        // El desembolso no existe: el 404 del servicio prueba que la
        // reautenticación pasó y que las credenciales no llegaron al esquema
        // estricto del reverso (que respondería 400).
        const result = await call('reverser', { reason, password: PASSWORD });
        assert.equal(result.status, 404, JSON.stringify(result.body));
        assert.match(result.body.message, /Desembolso no encontrado/);
      });

      await t.test('con MFA activo exige TOTP; el fallo cuenta para el bloqueo', async () => {
        const missing = await call('mfa', { reason, password: PASSWORD });
        assert.equal(missing.status, 401, JSON.stringify(missing.body));
        assert.equal(missing.body.code, 'REAUTHENTICATION_FAILED');
        await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
        const attempts = await client.query(
          'SELECT mfa_failed_attempts FROM memberships WHERE tenant_id = $1 AND id = $2',
          [fixture.tenantId, fixture.mfaMembershipId]
        );
        assert.equal(attempts.rows[0].mfa_failed_attempts, 1);

        const valid = await call('mfa', { reason, password: PASSWORD, totpCode: fixture.otp.generate() });
        assert.equal(valid.status, 404, JSON.stringify(valid.body));
      });

      await t.test('otra empresa: sin membresía allí la reautenticación falla', async () => {
        const result = await call('reverser-other-tenant', { reason, password: PASSWORD });
        assert.equal(result.status, 401, JSON.stringify(result.body));
        assert.equal(result.body.code, 'REAUTHENTICATION_FAILED');
      });
    });
  } finally {
    if (f) {
      await purgeTenant(client, f.tenantId);
      await purgeTenant(client, f.otherTenantId);
    }
    client.release();
    await pool.end();
  }
});
