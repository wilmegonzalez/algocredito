import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordPolicyMessage,
  passwordWithPolicySchema
} from '../src/core/security/password-policy.js';

test('new tenants use the secure twelve-character policy', () => {
  assert.deepEqual(DEFAULT_PASSWORD_POLICY, {
    minimumLength: 12,
    requireLowercase: true,
    requireUppercase: true,
    requireNumber: true,
    requireSpecial: true
  });
  assert.equal(passwordWithPolicySchema(DEFAULT_PASSWORD_POLICY).safeParse(
    'Tenant#2026A'
  ).success, true);
  assert.equal(passwordWithPolicySchema(DEFAULT_PASSWORD_POLICY).safeParse(
    'onlylowercase'
  ).success, false);
});

test('each tenant can define its own requirements without global state', () => {
  const tenantA = {
    minimumLength: 16, requireLowercase: true, requireUppercase: false,
    requireNumber: false, requireSpecial: false
  };
  const tenantB = {
    minimumLength: 8, requireLowercase: false, requireUppercase: false,
    requireNumber: true, requireSpecial: true
  };
  assert.match(passwordPolicyMessage('short', tenantA) ?? '', /16/);
  assert.equal(passwordPolicyMessage('1234567!', tenantB), null);
  assert.notEqual(passwordPolicyMessage('abcdefgh', tenantB), null);
});

test('cashier daily summary uses cash.view while consolidated reports stay restricted', () => {
  const routes = readFileSync(new URL(
    '../src/modules/cash/cash.routes.ts', import.meta.url
  ), 'utf8');
  assert.match(routes,
    /'\/cash\/daily-summary', allowPermission\('cash\.view'\)/);
  assert.match(routes,
    /'\/cash\/reports', allowPermission\('cash\.reports\.view'\)/);
});

