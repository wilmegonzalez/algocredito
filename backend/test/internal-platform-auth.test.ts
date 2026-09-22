import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import express from 'express';
import { after, before, test } from 'node:test';
import { config } from '../src/core/config/environment.js';
import {
  authenticateInternalMachine,
  parseInternalJsonBody
} from '../src/modules/internal-platform/internal-platform.middleware.js';
import { internalPlatformRepository as repository } from '../src/modules/internal-platform/internal-platform.repository.js';
import {
  hashInternalBody,
  signInternalRequest
} from '../src/modules/internal-platform/internal-platform.signature.js';
import type { InternalPlatformRequest } from '../src/modules/internal-platform/internal-platform.types.js';

const secret = Buffer.alloc(32, 9).toString('base64url');
const previousSecret = Buffer.alloc(32, 8).toString('base64url');
const originalConfig = {
  enabled: config.INTERNAL_PLATFORM_API_ENABLED,
  clientId: config.INTERNAL_PLATFORM_CLIENT_ID,
  keyId: config.INTERNAL_PLATFORM_CURRENT_KEY_ID,
  secret: config.INTERNAL_PLATFORM_CURRENT_SECRET,
  expires: config.INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT,
  previousKeyId: config.INTERNAL_PLATFORM_PREVIOUS_KEY_ID,
  previousSecret: config.INTERNAL_PLATFORM_PREVIOUS_SECRET,
  previousExpires: config.INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT
};
const originalConsumeNonce = repository.consumeNonce;
const originalAudit = repository.recordInternalAudit;
const nonces = new Set<string>();
const audits: Array<{ outcome?: string; reason?: string | null }> = [];
let server: Server;
let baseUrl = '';

before(async () => {
  Object.assign(config, {
    INTERNAL_PLATFORM_API_ENABLED: true,
    INTERNAL_PLATFORM_CLIENT_ID: 'control-plane-test',
    INTERNAL_PLATFORM_CURRENT_KEY_ID: 'current-test-key',
    INTERNAL_PLATFORM_CURRENT_SECRET: secret,
    INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT: '2099-01-01T00:00:00.000Z',
    INTERNAL_PLATFORM_PREVIOUS_KEY_ID: 'previous-test-key',
    INTERNAL_PLATFORM_PREVIOUS_SECRET: previousSecret,
    INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT: '2098-01-01T00:00:00.000Z'
  });
  repository.consumeNonce = async (input) => {
    const key = `${input.clientId}:${input.keyId}:${input.nonce}`;
    if (nonces.has(key)) return false;
    nonces.add(key);
    return true;
  };
  repository.recordInternalAudit = async (input) => {
    audits.push(input);
  };

  const app = express();
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID();
    next();
  });
  app.use(express.json({
    verify: (req, _res, buffer) => {
      (req as InternalPlatformRequest).rawBody = Buffer.from(buffer);
    }
  }));
  app.use(authenticateInternalMachine());
  app.use(parseInternalJsonBody);
  app.get('/internal/platform/tenants', (_req, res) => res.json({ authenticated: true }));
  app.post('/internal/platform/tenants/:tenantId/suspend', (req, res) => {
    res.json({ authenticated: true, body: req.body });
  });
  app.use((error: { status?: number; code?: string; message?: string }, _req: unknown, res: express.Response, _next: unknown) => {
    res.status(error.status ?? 500).json({ code: error.code, message: error.message });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Servidor de prueba inválido.');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  repository.consumeNonce = originalConsumeNonce;
  repository.recordInternalAudit = originalAudit;
  Object.assign(config, {
    INTERNAL_PLATFORM_API_ENABLED: originalConfig.enabled,
    INTERNAL_PLATFORM_CLIENT_ID: originalConfig.clientId,
    INTERNAL_PLATFORM_CURRENT_KEY_ID: originalConfig.keyId,
    INTERNAL_PLATFORM_CURRENT_SECRET: originalConfig.secret,
    INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT: originalConfig.expires,
    INTERNAL_PLATFORM_PREVIOUS_KEY_ID: originalConfig.previousKeyId,
    INTERNAL_PLATFORM_PREVIOUS_SECRET: originalConfig.previousSecret,
    INTERNAL_PLATFORM_PREVIOUS_SECRET_EXPIRES_AT: originalConfig.previousExpires
  });
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

function signedHeaders(input: {
  nonce?: string;
  keyId?: string;
  keySecret?: string;
  timestamp?: string;
} = {}) {
  const timestamp = input.timestamp ?? String(Math.floor(Date.now() / 1000));
  const nonce = input.nonce ?? randomUUID();
  const correlationId = randomUUID();
  const keyId = input.keyId ?? 'current-test-key';
  const bodyHash = hashInternalBody('');
  const signature = signInternalRequest(input.keySecret ?? secret, {
    method: 'GET',
    path: '/internal/platform/tenants',
    clientId: 'control-plane-test',
    keyId,
    timestamp,
    nonce,
    correlationId,
    actorId: '',
    idempotencyKey: '',
    bodyHash
  });
  return {
    'X-Internal-Client-Id': 'control-plane-test',
    'X-Internal-Key-Id': keyId,
    'X-Internal-Timestamp': timestamp,
    'X-Internal-Nonce': nonce,
    'X-Correlation-Id': correlationId,
    'X-Content-SHA256': bodyHash,
    'X-Internal-Signature': signature
  };
}

function signedPostHeaders(
  path: string,
  body: string,
  actorId = randomUUID(),
  idempotencyKey = `operation-${randomUUID()}`
) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID();
  const correlationId = randomUUID();
  const bodyHash = hashInternalBody(body);
  return {
    'Content-Type': 'application/json',
    'X-Internal-Client-Id': 'control-plane-test',
    'X-Internal-Key-Id': 'current-test-key',
    'X-Internal-Timestamp': timestamp,
    'X-Internal-Nonce': nonce,
    'X-Correlation-Id': correlationId,
    'X-Platform-Actor-Id': actorId,
    'Idempotency-Key': idempotencyKey,
    'X-Content-SHA256': bodyHash,
    'X-Internal-Signature': signInternalRequest(secret, {
      method: 'POST',
      path,
      clientId: 'control-plane-test',
      keyId: 'current-test-key',
      timestamp,
      nonce,
      correlationId,
      actorId,
      idempotencyKey,
      bodyHash
    })
  };
}

test('M2M válida es aceptada y la clave anterior permite rotación', async () => {
  const current = await fetch(`${baseUrl}/internal/platform/tenants`, {
    headers: signedHeaders()
  });
  assert.equal(current.status, 200);
  const previous = await fetch(`${baseUrl}/internal/platform/tenants`, {
    headers: signedHeaders({ keyId: 'previous-test-key', keySecret: previousSecret })
  });
  assert.equal(previous.status, 200);
});

test('JWT, cookie y DPoP normales son rechazados aunque exista firma M2M', async () => {
  for (const forbidden of [
    { Authorization: 'Bearer algocredito-user-jwt' },
    { Cookie: 'app_session=user-cookie' },
    { DPoP: 'normal-user-proof' }
  ]) {
    const response = await fetch(`${baseUrl}/internal/platform/tenants`, {
      headers: { ...signedHeaders(), ...forbidden }
    });
    assert.equal(response.status, 401);
    assert.equal((await response.json() as { code: string }).code, 'USER_AUTH_NOT_ACCEPTED');
  }
});

test('firma alterada y timestamp vencido son rechazados y auditados', async () => {
  const invalid = signedHeaders();
  invalid['X-Internal-Signature'] = 'A'.repeat(43);
  const badSignature = await fetch(`${baseUrl}/internal/platform/tenants`, { headers: invalid });
  assert.equal(badSignature.status, 401);
  const stale = await fetch(`${baseUrl}/internal/platform/tenants`, {
    headers: signedHeaders({ timestamp: String(Math.floor(Date.now() / 1000) - 600) })
  });
  assert.equal(stale.status, 401);
  assert.ok(audits.some((entry) => entry.reason === 'INVALID_MACHINE_SIGNATURE'));
  assert.ok(audits.some((entry) => entry.reason === 'STALE_MACHINE_REQUEST'));
});

test('un nonce válido solo se consume una vez', async () => {
  const headers = signedHeaders();
  assert.equal((await fetch(`${baseUrl}/internal/platform/tenants`, { headers })).status, 200);
  const replay = await fetch(`${baseUrl}/internal/platform/tenants`, { headers });
  assert.equal(replay.status, 409);
  assert.equal((await replay.json() as { code: string }).code, 'MACHINE_REQUEST_REPLAYED');
  assert.ok(audits.some((entry) => entry.reason === 'MACHINE_REQUEST_REPLAYED'));
});

test('escrituras firman el JSON crudo y exigen actor e idempotencia', async () => {
  const tenantId = randomUUID();
  const path = `/internal/platform/tenants/${tenantId}/suspend`;
  const body = JSON.stringify({ reason: 'Suspensión administrativa autorizada.' });
  const accepted = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: signedPostHeaders(path, body),
    body
  });
  assert.equal(accepted.status, 200);
  assert.deepEqual(
    (await accepted.json() as { body: unknown }).body,
    { reason: 'Suspensión administrativa autorizada.' }
  );

  const missingContext = signedPostHeaders(path, body, '', '');
  delete (missingContext as Partial<typeof missingContext>)['X-Platform-Actor-Id'];
  delete (missingContext as Partial<typeof missingContext>)['Idempotency-Key'];
  const missing = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: missingContext,
    body
  });
  assert.equal(missing.status, 400);
  assert.equal((await missing.json() as { code: string }).code, 'MUTATION_CONTEXT_REQUIRED');

  const original = JSON.stringify({ reason: 'Motivo original autorizado.' });
  const tampered = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: signedPostHeaders(path, original),
    body: JSON.stringify({ reason: 'Motivo alterado.' })
  });
  assert.equal(tampered.status, 401);
  assert.equal((await tampered.json() as { code: string }).code, 'BODY_HASH_MISMATCH');
});
