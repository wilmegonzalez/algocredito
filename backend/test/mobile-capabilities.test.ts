import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mobileCapabilitiesFor } from '../src/shared/mobile-capabilities.js';

test('mobile capabilities expose only modules authorized by backend permissions', () => {
  const result = mobileCapabilitiesFor(
    ['dashboard.view', 'clients.view', 'payments.create', 'payments.view'],
    undefined,
    false
  );
  assert.equal(result.platform, 'MOBILE');
  assert.equal(result.canWrite, true);
  assert.deepEqual(result.modules, [
    'dashboard', 'payments', 'clients', 'documents', 'settings'
  ]);
});

test('mobile capabilities honor wildcard and subscription read-only state', () => {
  const result = mobileCapabilitiesFor(
    ['*'],
    { canWrite: false } as never,
    true
  );
  assert.equal(result.canWrite, false);
  assert.ok(result.modules.includes('reports'));
  assert.ok(result.modules.includes('users'));
  assert.ok(result.modules.includes('subscription'));
});

test('roles-only administrators receive the mobile users security module', () => {
  const result = mobileCapabilitiesFor(
    ['roles.view', 'roles.manage'],
    undefined,
    false
  );
  assert.ok(result.modules.includes('users'));
});

test('people and payroll remain independently gated for mobile', () => {
  const employeesOnly = mobileCapabilitiesFor(['employees.view'], undefined, false);
  assert.ok(employeesOnly.modules.includes('employees'));
  assert.ok(!employeesOnly.modules.includes('payroll'));

  const payrollOnly = mobileCapabilitiesFor(
    ['employees.view', 'payroll.view'],
    undefined,
    false
  );
  assert.ok(payrollOnly.modules.includes('payroll'));
});
