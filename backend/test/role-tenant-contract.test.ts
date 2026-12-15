import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { canAdministerRolePermissions, grantsPermission } from '../src/core/security/permissions.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..');
const roleService = readFileSync(
  path.join(backendRoot, 'src/modules/roles/roles.service.ts'),
  'utf8'
);
const roleMigration = readFileSync(
  path.join(
    workspaceRoot,
    'database/algocredito_upgrade_019_role_tenant_isolation.sql'
  ),
  'utf8'
);
const adminVoidMigration = readFileSync(
  path.join(
    workspaceRoot,
    'database/algocredito_upgrade_020_admin_payment_void_permission.sql'
  ),
  'utf8'
);
const installSchema = readFileSync(
  path.join(workspaceRoot, 'database/algocredito_install.sql'),
  'utf8'
);

test('every role read, update and delete is scoped by the authenticated tenant', () => {
  assert.match(roleService, /WHERE r\.tenant_id = \$1/);
  assert.match(roleService, /WHERE tenant_id = \$1 AND id = \$2[\s\S]*FOR UPDATE/g);
  assert.match(roleService, /UPDATE roles[\s\S]*WHERE tenant_id = \$1 AND id = \$2/);
  assert.match(roleService, /DELETE FROM roles WHERE tenant_id = \$1 AND id = \$2/);
  assert.match(roleService, /FROM membership_roles/);
  assert.match(roleService, /WHERE tenant_id = \$1 AND role_id = \$2/);
  assert.ok(
    (roleService.match(/TARGET_ROLE_HIGHER/g) ?? []).length >= 3,
    'update, delete and response mapping must preserve the privilege boundary'
  );
  assert.ok(
    (roleService.match(/!canAdministerRolePermissions\(auth, /g) ?? []).length === 4,
    'new and existing role permissions are checked against the actor'
  );
});

test('Owner can delegate explicit compliance permissions without acquiring operational access', () => {
  const owner = { role: 'CUSTOM', roleCode: 'CUSTOM_COMPAT', isTenantOwner: true, permissions: ['*'] };
  const operator = { role: 'CUSTOM', roleCode: 'CUSTOM_OPERATOR', permissions: ['roles.manage', '*'] };
  for (const permission of ['compliance.reports.export', 'compliance.program.manage', 'compliance.investigations.decide']) {
    assert.equal(grantsPermission(owner.permissions, permission), false);
    assert.equal(canAdministerRolePermissions(owner, [permission]), true);
    assert.equal(canAdministerRolePermissions(operator, [permission]), false);
    assert.equal(canAdministerRolePermissions({ ...operator, roleCode: 'OWNER' }, [permission]), false);
  }
});

test('database role identity and names are composite tenant constraints', () => {
  const rolesDefinition = installSchema.match(
    /CREATE TABLE IF NOT EXISTS roles \([\s\S]*?\n\);/
  )?.[0] ?? '';
  assert.match(rolesDefinition, /UNIQUE \(tenant_id, id\)/);
  assert.match(rolesDefinition, /UNIQUE \(tenant_id, code\)/);
  assert.match(rolesDefinition, /UNIQUE \(tenant_id, name\)/);
  assert.match(roleMigration, /roles_tenant_id_name_key UNIQUE \(tenant_id, name\)/);
});

test('collector migration removes client editing only inside each tenant context', () => {
  assert.match(roleMigration, /set_config\('app\.tenant_id', organization_id::text, true\)/);
  assert.match(roleMigration, /array_remove\(permissions, 'clients\.edit'\)/);
  assert.match(roleMigration, /WHERE tenant_id = organization_id[\s\S]*code = 'COLLECTOR'/);
});

test('admin payment void repair is tenant scoped and idempotent', () => {
  assert.match(
    adminVoidMigration,
    /set_config\('app\.tenant_id', organization_id::text, true\)/
  );
  assert.match(
    adminVoidMigration,
    /permissions \|\| ARRAY\['payments\.void'\]::text\[\]/
  );
  assert.match(
    adminVoidMigration,
    /SELECT DISTINCT permission[\s\S]*ORDER BY permission/
  );
  assert.match(
    adminVoidMigration,
    /WHERE tenant_id = organization_id[\s\S]*code = 'ADMIN'[\s\S]*is_system = true/
  );
  assert.match(
    adminVoidMigration,
    /VALUES \(20, 'repair_admin_payment_void_permission_under_tenant_rls'\)/
  );
});
