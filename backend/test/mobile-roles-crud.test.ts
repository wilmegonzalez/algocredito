import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  rolePayloadSchema,
  teamMemberSchema
} from '../src/shared/http/request-helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const roles = read('src/modules/roles/roles.service.ts');
const roleRoutes = read('src/modules/roles/roles.routes.ts');
const users = read('src/modules/users/users.service.ts');
const usersRepository = read('src/modules/users/users.repository.ts');
const authFlow = read('src/modules/auth/auth-flow.service.ts');

test('role CRUD stays backend-authorized and tenant scoped', () => {
  assert.match(roleRoutes, /allowAnyPermission\('roles\.view', 'team\.manage'\)/);
  assert.match(roleRoutes, /post\('\/roles', allowPermission\('roles\.manage'\)/);
  assert.match(roleRoutes, /patch\('\/roles\/:roleId', allowPermission\('roles\.manage'\)/);
  assert.match(roleRoutes, /delete\('\/roles\/:roleId', allowPermission\('roles\.manage'\)/);
  assert.match(roles, /WHERE r\.tenant_id = \$1/);
  assert.match(roles, /No puedes conceder permisos que tu propio acceso no posee/);
  assert.match(roles, /FROM membership_roles/);
});

test('role inputs validate catalog dependencies in backend', () => {
  assert.equal(rolePayloadSchema.safeParse({
    name: 'Cobros',
    description: '',
    permissions: ['payments.create']
  }).success, false);
  assert.equal(rolePayloadSchema.safeParse({
    name: 'Cobros',
    description: '',
    permissions: ['payments.view', 'loans.view', 'payments.create']
  }).success, true);
});

test('new users accept several tenant roles through official relation', () => {
  const parsed = teamMemberSchema.parse({
    firstName: 'Ana',
    lastName: 'Pérez',
    username: 'ana.roles',
    email: 'ana.roles@example.com',
    password: 'Temporal123!',
    roleId: '11111111-1111-4111-8111-111111111111',
    additionalRoleIds: ['22222222-2222-4222-8222-222222222222']
  });
  assert.equal(parsed.additionalRoleIds?.length, 1);
  assert.match(users, /replaceAdditionalRoles/);
  assert.match(users, /No puedes asignar roles con permisos superiores/);
});

test('additional roles drive session and roster effective permissions', () => {
  assert.match(
    authFlow,
    /membership_effective_permissions_058\(m\.tenant_id, m\.id\) AS permissions/
  );
  assert.match(
    usersRepository,
    /membership_effective_permissions_058\(m\.tenant_id, m\.id\) AS permissions/
  );
  assert.match(users, /MEMBERSHIP_ROLES_CHANGED/);
  assert.match(users, /roleAssignmentsChanged/);
});

test('role permission changes invalidate affected tenant sessions', () => {
  assert.match(roles, /revoked_reason = 'ROLE_PERMISSIONS_CHANGED'/);
  assert.match(roles, /link\.tenant_id = session\.tenant_id/);
  assert.match(roles, /link\.membership_id = session\.membership_id/);
  assert.match(roles, /link\.role_id = \$2/);
});
