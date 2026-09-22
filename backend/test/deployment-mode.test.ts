import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertTenantMatchesDeployment,
  buildDeploymentPolicy
} from '../src/core/config/deployment.js';
import { usernameSchema } from '../src/shared/identity.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const databaseRoot = path.join(workspaceRoot, 'outputs', 'algocredito-database');

test('CLOUD enables SaaS and multi-tenant selection', () => {
  const policy = buildDeploymentPolicy({
    deploymentMode: 'CLOUD',
    tenancyMode: 'MULTI_TENANT'
  });
  assert.equal(policy.publicRegistrationEnabled, true);
  assert.equal(policy.organizationSelectionEnabled, true);
  assert.equal(policy.subscriptionsEnabled, true);
  assert.doesNotThrow(() => assertTenantMatchesDeployment(policy, crypto.randomUUID()));
});

test('ON_PREMISES disables SaaS and accepts only its configured tenant', () => {
  const tenantId = crypto.randomUUID();
  const policy = buildDeploymentPolicy({
    deploymentMode: 'ON_PREMISES',
    tenancyMode: 'SINGLE_TENANT',
    singleTenantId: tenantId
  });
  assert.equal(policy.publicRegistrationEnabled, false);
  assert.equal(policy.organizationSelectionEnabled, false);
  assert.equal(policy.subscriptionsEnabled, false);
  assert.doesNotThrow(() => assertTenantMatchesDeployment(policy, tenantId));
  assert.throws(
    () => assertTenantMatchesDeployment(policy, crypto.randomUUID()),
    (error: unknown) => (
      error as { code?: string; }
    ).code === 'INVALID_DEPLOYMENT_TENANT'
  );
});

test('invalid deployment combinations fail closed', () => {
  assert.throws(() => buildDeploymentPolicy({
    deploymentMode: 'CLOUD',
    tenancyMode: 'SINGLE_TENANT',
    singleTenantId: crypto.randomUUID()
  }));
  assert.throws(() => buildDeploymentPolicy({
    deploymentMode: 'ON_PREMISES',
    tenancyMode: 'MULTI_TENANT'
  }));
  assert.throws(() => buildDeploymentPolicy({
    deploymentMode: 'ON_PREMISES',
    tenancyMode: 'SINGLE_TENANT'
  }));
});

test('username is mandatory, normalized and rejects reserved identities', () => {
  assert.equal(usernameSchema.parse('  Wilme.G  '), 'wilme.g');
  for (const reserved of ['admin', 'ROOT', ' System ', 'support']) {
    assert.equal(usernameSchema.safeParse(reserved).success, false);
  }
  assert.equal(usernameSchema.safeParse('').success, false);
  assert.equal(usernameSchema.safeParse('nombre con espacios').success, false);
});

test('HTTP services enforce local setup, registration and SaaS gates in backend', () => {
  const registration = readFileSync(
    path.join(backendRoot, 'src/modules/auth/registration.service.ts'),
    'utf8'
  );
  const bootstrap = readFileSync(
    path.join(backendRoot, 'src/modules/auth/bootstrap.service.ts'),
    'utf8'
  );
  const subscription = readFileSync(
    path.join(backendRoot, 'src/modules/subscriptions/subscription.middleware.ts'),
    'utf8'
  );
  assert.match(registration, /PUBLIC_REGISTRATION_DISABLED/);
  assert.match(bootstrap, /ON_PREMISES_SETUP_TOKEN/);
  assert.match(bootstrap, /pg_advisory_xact_lock/);
  assert.match(bootstrap, /requireInitialDpop/);
  assert.match(subscription, /subscriptionsEnabled/);
});

test('migration 024 reports conflicts and never invents usernames', () => {
  const preflight = readFileSync(
    path.join(databaseRoot, 'algocredito_preflight_024_deployment_usernames.sql'),
    'utf8'
  );
  const upgrade = readFileSync(
    path.join(databaseRoot, 'algocredito_upgrade_024_deployment_usernames.sql'),
    'utf8'
  );
  const identityUpgrade = readFileSync(
    path.join(databaseRoot, 'algocredito_upgrade_022_identity_clients_trial_limits.sql'),
    'utf8'
  );
  assert.match(preflight, /Usuarios sin username/);
  assert.match(preflight, /Username duplicado/);
  assert.match(preflight, /Correo duplicado/);
  assert.doesNotMatch(identityUpgrade, /generated_usernames/);
  assert.doesNotMatch(upgrade, /\bUPDATE\s+users\b/i);
  assert.match(upgrade, /users_normalized_username_key/);
  assert.match(upgrade, /users_username_reserved_024/);
  assert.match(upgrade, /version,\s*name[\s\S]*24/);
});
