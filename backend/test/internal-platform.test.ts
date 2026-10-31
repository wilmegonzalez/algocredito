import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  canonicalInternalRequest,
  hashInternalBody,
  signInternalRequest,
  verifyInternalSignature
} from '../src/modules/internal-platform/internal-platform.signature.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const database = path.resolve(root, '..', 'database');
const moduleRoot = path.join(root, 'src', 'modules', 'internal-platform');

test('firma M2M cubre método, ruta, identidad, replay, actor, idempotencia y cuerpo', () => {
  const secret = Buffer.alloc(32, 7).toString('base64url');
  const input = {
    method: 'POST',
    path: '/internal/platform/tenants/8f1603f8-9f30-4b25-bf67-87eecdf23daf/trial/extend',
    clientId: 'algocredito-control-plane',
    keyId: 'key-2026-08',
    timestamp: '1786233600',
    nonce: '3130fa62-927b-4704-8621-8fd58d9cb754',
    correlationId: 'f8440a4d-7ee2-4db2-a540-20db2a80e269',
    actorId: '740c659a-34d7-4d55-85bc-e720a7415a36',
    idempotencyKey: 'trial-extension-001',
    bodyHash: hashInternalBody('{"days":14,"reason":"Atención comercial autorizada."}')
  };
  const signature = signInternalRequest(secret, input);
  assert.equal(verifyInternalSignature(secret, input, signature), true);
  assert.equal(
    verifyInternalSignature(secret, { ...input, idempotencyKey: 'different-key' }, signature),
    false
  );
  assert.equal(canonicalInternalRequest(input).split('\n').length, 10);
});

test('el router expone solamente el contrato interno solicitado', () => {
  const source = readFileSync(
    path.join(moduleRoot, 'internal-platform.routes.ts'),
    'utf8'
  );
  for (const route of [
    "get('/tenants'",
    "get('/operations/health'",
    "'/operations/health/:component'",
    "get('/tenants/:tenantId'",
    "get('/tenants/:tenantId/overview'",
    "post('/tenants/:tenantId/suspend'",
    "post('/tenants/:tenantId/reactivate'",
    "post('/tenants/:tenantId/trial/extend'",
    "'/tenants/:tenantId/trial/grant-14-days'",
    "'/tenants/:tenantId/subscription'",
    "'/tenants/:tenantId/subscription/extend'",
    "'/tenants/:tenantId/subscription/change-plan'",
    "'/tenants/:tenantId/subscription/algoback-link'",
    "'/tenants/:tenantId/subscription/cancellation-recovery'",
    "'/tenants/:tenantId/account-authorizations'",
    "get('/tenants/:tenantId/account-institution-links'",
    "'/tenants/:tenantId/account-institution-links/documents/:documentId'",
    "post('/tenants/:tenantId/account-institution-links/:linkId/decision'"
  ]) assert.match(source, new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal((source.match(/internalPlatformRouter\.(?:get|post)\s*\(/g) ?? []).length, 20);
  assert.match(source, /requireInternalMachine/);
  assert.match(source, /rateLimit/);
});

test('la lectura interna limita detalle individual y overview usa solo agregados SaaS', () => {
  const repository = readFileSync(
    path.join(moduleRoot, 'internal-platform.repository.ts'),
    'utf8'
  );
  assert.match(repository, /"userCount"/);
  assert.match(repository, /"branchCount"/);
  assert.match(repository, /legal_name AS "legalName"/);
  assert.match(repository, /platform_suspended_at/);
  assert.doesNotMatch(repository, /(?:first_name|last_name|document_number|loan_number|principal|total_payable|receipt_number)/i);
  assert.match(repository, /count\(\*\)::int FROM clients/);
  assert.match(repository, /count\(\*\)::int FROM loans/);
  assert.match(repository, /sum\(file\.byte_size\)/);
  assert.match(repository, /FROM operational_alerts/);
});

test('migración 071 conserva trials, evita dos activos y aísla estado por tenant', () => {
  const migration = readFileSync(
    path.join(database, 'algocredito_upgrade_071_internal_platform_api.sql'),
    'utf8'
  );
  assert.match(migration, /CREATE TABLE IF NOT EXISTS subscription_trial_periods/);
  assert.match(migration, /WHERE closed_at IS NULL/);
  assert.match(migration, /CONTROL_PLANE_REGRANT/);
  assert.match(migration, /ALTER TABLE subscription_trial_periods FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /ALTER TABLE internal_platform_idempotency FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS internal_platform_audit_log/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS internal_platform_nonces/);
  assert.doesNotMatch(migration, /ALTER TABLE (?:clients|loans|payments|installments|cash_)/i);
});

test('migración 074 pagina y filtra catálogo mínimo sin datos financieros', () => {
  const migration = readFileSync(
    path.join(database, 'algocredito_upgrade_074_internal_platform_tenant_catalog.sql'),
    'utf8'
  );
  assert.match(migration, /internal_platform_tenant_ids_v074/);
  assert.match(migration, /SECURITY INVOKER/);
  assert.match(migration, /REVOKE ALL ON FUNCTION/);
  assert.match(migration, /set_config\('app\.tenant_id'/);
  assert.match(migration, /p_offset\+p_limit/);
  assert.doesNotMatch(migration, /\b(?:clients|loans|payments|documents)\b/i);
});

test('catálogo mantiene fallback paginado si falta permiso de función', () => {
  const repository = readFileSync(
    path.join(moduleRoot, 'internal-platform.repository.ts'),'utf8'
  );
  const service = readFileSync(
    path.join(moduleRoot, 'internal-platform.service.ts'),'utf8'
  );
  assert.match(repository,/listOrganizationIds/);
  assert.match(service,/code\?\:unknown\}\)\.code!==['"]42501['"]/);
  assert.match(service,/catalogFallback=true/);
  assert.match(service,/slice\(input\.offset,input\.offset\+input\.limit\)/);
});

test('trial usa reloj PostgreSQL y suma días sobre el final existente', () => {
  const repository = readFileSync(
    path.join(moduleRoot, 'internal-platform.repository.ts'),
    'utf8'
  );
  assert.match(repository, /ends_at=ends_at \+ make_interval\(days => \$2::int\)/);
  assert.match(repository, /CURRENT_TIMESTAMP \+ interval '14 days'/);
  assert.doesNotMatch(repository, /new Date\(\)/);
});

test('extensión pagada exige fecha base y suma sobre vencimiento original', () => {
  const repository = readFileSync(
    path.join(moduleRoot, 'internal-platform.repository.ts'),
    'utf8'
  );
  assert.match(repository, /CURRENT_PERIOD_END_REQUIRED/);
  assert.match(
    repository,
    /current_period_ends_at=current_period_ends_at \+ make_interval\(days => \$2::int\)/
  );
  assert.doesNotMatch(repository, /COALESCE\(current_period_ends_at,CURRENT_TIMESTAMP\)/);
  assert.doesNotMatch(repository, /GREATEST\([\s\S]{0,80}current_period_ends_at/);
});

test('configuración M2M falla rápido si falta o reutiliza un secreto', () => {
  const sharedSecret = Buffer.alloc(32, 3).toString('base64url');
  const baseEnvironment = {
    ...process.env,
    NODE_ENV: 'test',
    DEPLOYMENT_MODE: 'CLOUD',
    TENANCY_MODE: 'MULTI_TENANT',
    INTERNAL_PLATFORM_API_ENABLED: 'true',
    INTERNAL_PLATFORM_CLIENT_ID: 'control-plane-test',
    INTERNAL_PLATFORM_CURRENT_KEY_ID: 'current-test-key',
    INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT: '2099-01-01T00:00:00.000Z'
  };
  const load = (environment: NodeJS.ProcessEnv) => spawnSync(
    process.execPath,
    ['--import', 'tsx', '-e', "import('./src/core/config/environment.ts')"],
    { cwd: root, env: environment, encoding: 'utf8' }
  );
  const missing = load({ ...baseEnvironment, INTERNAL_PLATFORM_CURRENT_SECRET: '' });
  assert.notEqual(missing.status, 0);
  const reused = load({
    ...baseEnvironment,
    JWT_SECRET: sharedSecret,
    INTERNAL_PLATFORM_CURRENT_SECRET: sharedSecret
  });
  assert.notEqual(reused.status, 0);
  assert.match(`${reused.stdout}${reused.stderr}`, /independiente de secretos de usuarios/);
  const valid = load({
    ...baseEnvironment,
    JWT_SECRET: Buffer.alloc(32, 4).toString('base64url'),
    INTERNAL_PLATFORM_CURRENT_SECRET: sharedSecret
  });
  assert.equal(valid.status, 0, valid.stderr);
});

test('auditoría de seguridad: la API interna HMAC no revisa ni decide representaciones', () => {
  const service = readFileSync(path.join(moduleRoot, 'internal-platform.service.ts'), 'utf8');
  const controller = readFileSync(path.join(moduleRoot, 'internal-platform.controller.ts'), 'utf8');
  // Ninguna escritura de la vinculación ni lectura del respaldo privado desde el proceso público.
  assert.doesNotMatch(service, /UPDATE\s+account_institution_links/i);
  assert.doesNotMatch(service, /decideInstitutionLink|getInstitutionLinkDocument|readStoredFile/);
  assert.doesNotMatch(controller, /readStoredFile|institutionLinkDecisionSchema/);
  assert.match(controller, /INTERNAL_INSTITUTION_REVIEW_RETIRED/);
  assert.match(controller, /export const postInstitutionLinkDecision = retiredInstitutionReview;/);
  assert.match(controller, /export const getInstitutionLinkDocument = retiredInstitutionReview;/);
});

test('auditoría de seguridad: las rutas retiradas responden 410 sin efecto', async () => {
  const { postInstitutionLinkDecision, getInstitutionLinkDocument } = await import('../src/modules/internal-platform/internal-platform.controller.js');
  for (const handler of [postInstitutionLinkDecision, getInstitutionLinkDocument]) {
    let status = 0; let body: { code?: string } = {};
    const res = { status(code: number) { status = code; return res; }, json(value: { code?: string }) { body = value; return res; } };
    let forwarded = false;
    await handler({ body: { decision: 'APPROVE', expectedVersion: 1, reason: 'Intento por HMAC' }, params: {} } as never, res as never, () => { forwarded = true; });
    assert.equal(status, 410);
    assert.equal(body.code, 'INTERNAL_INSTITUTION_REVIEW_RETIRED');
    assert.equal(forwarded, false);
  }
});
