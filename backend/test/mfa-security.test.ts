import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  decryptMfaSecret,
  encryptMfaSecret
} from '../src/modules/mfa/mfa-crypto.service.js';
import {
  OWNER_ONLY_GRANT_PERMISSIONS,
  DEFAULT_TENANT_ROLES
} from '../src/core/security/permissions.js';
import {
  isFreshTotpCounter,
  mfaLockSeconds,
  requiresMfa
} from '../src/modules/mfa/mfa.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('MFA secrets are authenticated ciphertext and decrypt without plaintext storage', () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  const encrypted = encryptMfaSecret(secret);
  assert.notEqual(encrypted.ciphertext.toString('utf8'), secret);
  assert.equal(encrypted.iv.length, 12);
  assert.equal(encrypted.authTag.length, 16);
  assert.equal(decryptMfaSecret(encrypted), secret);

  const tampered = {
    ...encrypted,
    ciphertext: Buffer.from(encrypted.ciphertext)
  };
  tampered.ciphertext[0] = (tampered.ciphertext[0] ?? 0) ^ 1;
  assert.throws(() => decryptMfaSecret(tampered));
});

test('sensitive MFA permissions are excluded from the default administrator', () => {
  const administrator = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN');
  assert.ok(administrator);
  for (const permission of OWNER_ONLY_GRANT_PERMISSIONS) {
    assert.equal(administrator.permissions.includes(permission as never), false);
  }
});

test('MFA applies to individual opt-in and tenant policy without role bypass', () => {
  assert.equal(requiresMfa(false, false), false);
  assert.equal(requiresMfa(true, false), true);
  assert.equal(requiresMfa(false, true), true);
  assert.equal(requiresMfa(true, true), true);
});

test('TOTP counters are one-use and failed attempts lock progressively', () => {
  assert.equal(isFreshTotpCounter(null, 100), true);
  assert.equal(isFreshTotpCounter(100, 100), false);
  assert.equal(isFreshTotpCounter(100, 99), false);
  assert.equal(isFreshTotpCounter(100, 101), true);
  assert.equal(mfaLockSeconds(4), 0);
  assert.equal(mfaLockSeconds(5), 60);
  assert.equal(mfaLockSeconds(6), 120);
  assert.equal(mfaLockSeconds(20), 3600);
});

test('login source cannot create a definitive session before the MFA decision', () => {
  const source = readFileSync(
    path.join(root, 'src/modules/auth/login.service.ts'),
    'utf8'
  );
  const singleTenant = source.indexOf('const mfaChallenge = await beginMfaLogin(');
  const sessionCreation = source.indexOf('const session = await createLoginSession(');
  assert.ok(singleTenant >= 0);
  assert.ok(sessionCreation > singleTenant);
  assert.match(source, /if \(mfaChallenge\) \{\s*res\.json\(mfaChallenge\);\s*return;/);
});

test('protected requests enforce MFA from PostgreSQL session state', () => {
  const source = readFileSync(
    path.join(root, 'src/core/security/auth.middleware.ts'),
    'utf8'
  );
  assert.match(source, /require_mfa_for_all_users AS "requireMfaForAllUsers"/);
  assert.match(source, /s\.mfa_verified_at AS "mfaVerifiedAt"/);
  assert.match(source, /revoked_reason[\s\S]*MFA_REQUIRED|MFA_REQUIRED/);
});

test('administrative MFA reset is tenant scoped and protects self and owner', () => {
  const source = readFileSync(
    path.join(root, 'src/modules/mfa/mfa.service.ts'),
    'utf8'
  );
  assert.match(source, /membershipId === auth\.membershipId/);
  assert.match(source, /auth\.isTenantOwner !== true && targetResult\.rows\[0\]\.isTenantOwner/);
  assert.match(source, /membership_is_owner_237\(m\.tenant_id,m\.id\) AS "isTenantOwner"/);
  assert.match(source, /WHERE m\.tenant_id = \$1 AND m\.id = \$2/);
  assert.match(source, /MFA_ADMINISTRATIVE_RESET/);
  assert.match(source, /const targetPermissions = await effectivePermissions/);
  assert.match(source, /TARGET_ACCESS_HIGHER/);
  assert.match(source, /!hasPermission\(auth, permission\)/);
});

test('Angular keeps DPoP and does not save a definitive session before MFA', () => {
  const interceptor = readFileSync(
    path.join(root, '../frontend/src/app/core/auth.interceptor.ts'),
    'utf8'
  );
  const authPage = readFileSync(
    path.join(root, '../frontend/src/app/features/auth/pages/auth.page.ts'),
    'utf8'
  );
  assert.match(interceptor, /\/auth\/mfa\/preauth\/setup/);
  assert.match(interceptor, /\/auth\/mfa\/preauth\/verify/);
  assert.match(authPage, /if \('requiresMfa' in response\)/);
  assert.match(authPage, /mfaPreauthVerify/);
  assert.match(authPage, /recoveryCodes/);
});

test('Angular MFA preauthentication sends the DPoP key without unsupported device fields', () => {
  const interceptor = readFileSync(
    path.join(root, '../frontend/src/app/core/auth.interceptor.ts'),
    'utf8'
  );
  assert.match(interceptor, /const includesDeviceDescription =/);
  // La ruta se compara con `matchesApiPath`, que evita el falso positivo de
  // un `includes` sobre la URL completa.
  assert.match(
    interceptor,
    /matchesApiPath\(request\.url, \['\/auth\/select-organization'\]\)/
  );
  assert.match(
    interceptor,
    /\.\.\.\(includesDeviceDescription \? \{ deviceName: dpop\.deviceName\(\) \} : \{\}\)/
  );
  assert.doesNotMatch(
    interceptor,
    /dpopPublicJwk: publicJwk,\s*deviceName: dpop\.deviceName\(\)/
  );
});

test('migration forces tenant RLS and never stores recovery plaintext', () => {
  const migration = readFileSync(
    path.join(root, '../database/algocredito_upgrade_021_totp_mfa.sql'),
    'utf8'
  );
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /current_setting\(''app\.tenant_id''/);
  assert.match(migration, /code_hash varchar\(100\) NOT NULL/);
  assert.doesNotMatch(migration, /\brecovery_code\s+(?:text|varchar)/i);
  assert.match(migration, /mfa_verified_at timestamptz/);
});
