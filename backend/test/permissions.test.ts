import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { allowPermission } from '../src/core/security/auth.middleware.js';
import {
  DEFAULT_TENANT_ROLES,
  grantsPermission,
  legacyRoleFromCode,
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';

test('permission catalog has unique keys', () => {
  assert.equal(new Set(PERMISSION_KEYS).size, PERMISSION_KEYS.length);
});

test('default roles satisfy permission dependencies', () => {
  for (const role of DEFAULT_TENANT_ROLES) {
    if (role.permissions.includes('*')) continue;
    const selected = new Set<string>(role.permissions);
    for (const permission of role.permissions) {
      const dependencies = PERMISSION_DEPENDENCIES[
        permission as keyof typeof PERMISSION_DEPENDENCIES
      ] ?? [];
      dependencies.forEach((dependency) => assert.equal(
        selected.has(dependency),
        true,
        `${role.code} requires ${dependency} for ${permission}`
      ));
    }
  }
});

test('owner wildcard grants every permission', () => {
  assert.equal(grantsPermission(['*'], 'roles.manage'), true);
  assert.equal(grantsPermission(['clients.view'], 'roles.manage'), false);
});

test('company policy management is administrative by default', () => {
  const admin = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN');
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  assert.equal(admin?.permissions.includes('organization.view'), true);
  assert.equal(admin?.permissions.includes('organization.manage'), true);
  assert.equal(collector?.permissions.includes('organization.manage'), false);
});

test('client approval and assigned collector permissions follow separation of duties', () => {
  const admin = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN');
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  assert.equal(admin?.permissions.includes('clients.approve'), true);
  assert.equal(admin?.permissions.includes('clients.assign'), true);
  assert.equal(admin?.permissions.includes('portfolio.assigned'), false);
  assert.equal(collector?.permissions.includes('clients.approve'), false);
  assert.equal(collector?.permissions.includes('clients.edit'), false);
  assert.equal(collector?.permissions.includes('loans.create'), false);
  assert.equal(collector?.permissions.includes('payments.create'), true);
  assert.equal(collector?.permissions.includes('portfolio.assigned'), true);
});

test('default collector is rejected by the backend client editing middleware', () => {
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  assert.ok(collector);
  let statusCode = 200;
  let responseBody: unknown;
  let continued = false;
  const middleware = allowPermission('clients.edit');
  middleware(
    {
      auth: {
        role: 'COLLECTOR',
        roleCode: 'COLLECTOR',
        permissions: [...collector.permissions]
      }
    } as unknown as Request,
    {
      status(value: number) {
        statusCode = value;
        return this;
      },
      json(value: unknown) {
        responseBody = value;
        return this;
      }
    } as unknown as Response,
    () => {
      continued = true;
    }
  );
  assert.equal(statusCode, 403);
  // Código estable y el permiso que falta: la pantalla explica qué hace
  // falta y un administrador sabe qué conceder. Nada más se expone.
  assert.deepEqual(responseBody, {
    code: 'PERMISSION_DENIED',
    message: 'No tienes permiso para realizar esta acción.',
    details: { permissions: ['clients.edit'] }
  });
  assert.equal(continued, false);
});

test('custom role codes keep the compatible enum value', () => {
  assert.equal(legacyRoleFromCode('ADMIN'), 'ADMIN');
  assert.equal(legacyRoleFromCode('CUSTOM_SUPERVISOR'), 'CUSTOM');
});
