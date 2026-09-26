import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_TENANT_ROLES,
  OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');
const database = (path: string) => readFileSync(new URL(`../database/${path}`, root), 'utf8');
const frontend = (path: string) => readFileSync(new URL(`../frontend/src/app/${path}`, root), 'utf8');

test('plan de cuentas (138): permisos separados para ver, configurar y administrar el catálogo', () => {
  for (const key of ['accounting.view', 'accounting.settings.manage', 'accounting.accounts.manage']) {
    assert.ok(PERMISSION_KEYS.includes(key as never), `${key} está en el catálogo de permisos`);
  }
  // Configurar y administrar exigen ver; ninguno concede el otro.
  assert.deepEqual(PERMISSION_DEPENDENCIES['accounting.settings.manage'], ['accounting.view']);
  assert.deepEqual(PERMISSION_DEPENDENCIES['accounting.accounts.manage'], ['accounting.view']);
  // Sensibles: solo el propietario los concede, y el administrador no los trae.
  assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes('accounting.settings.manage'));
  assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes('accounting.accounts.manage'));
  const admin = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN')!;
  assert.ok(!admin.permissions.includes('accounting.settings.manage'));
  assert.ok(!admin.permissions.includes('accounting.accounts.manage'));

  const routes = source('src/modules/accounting/accounting.routes.ts');
  const guarded = (method: string, path: string, permission: string) => assert.match(
    routes,
    new RegExp(`accountingRouter\\.${method}\\(\\s*'${path.replace(/[/:]/g, (c) => `\\${c}`)}',\\s*allowPermission\\('${permission.replace(/\./g, '\\.')}'\\)`),
    `${method.toUpperCase()} ${path} exige ${permission}`
  );
  guarded('get', '/accounting/accounts', 'accounting.view');
  guarded('post', '/accounting/accounts', 'accounting.accounts.manage');
  guarded('patch', '/accounting/accounts/:accountId', 'accounting.accounts.manage');
  guarded('delete', '/accounting/accounts/:accountId', 'accounting.accounts.manage');
  guarded('get', '/accounting/settings', 'accounting.view');
  guarded('post', '/accounting/settings/initialize', 'accounting.settings.manage');
  guarded('put', '/accounting/settings', 'accounting.settings.manage');
  guarded('get', '/accounting/chart-templates', 'accounting.view');

  // El cliente conoce el permiso de escritura del módulo.
  assert.match(frontend('core/session.service.ts'), /'accounting\.settings\.manage'/);
});

test('plan de cuentas (138): la base garantiza árbol, posteo, historia y aislamiento', () => {
  const migration = database('algocredito_upgrade_138_accounting_chart_profile.sql');
  // Sin tabla paralela: el catálogo existente pasa a árbol.
  assert.doesNotMatch(migration, /CREATE TABLE IF NOT EXISTS accounting_accounts\b/);
  for (const column of ['parent_id uuid', 'level smallint', 'is_system boolean', 'accounting_profile varchar(30)', 'currency_restriction char(3)']) {
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column.replace(/[()]/g, '\\$&')}`));
  }
  for (const guard of [
    'ACCOUNTING_ACCOUNT_PARENT_POSTABLE', 'ACCOUNTING_ACCOUNT_CLASS_MISMATCH',
    'ACCOUNTING_ACCOUNT_HAS_ACTIVE_CHILDREN', 'ACCOUNTING_ACCOUNT_SYSTEM_LOCKED',
    'ACCOUNTING_ACCOUNT_CANNOT_BE_DELETED', 'ACCOUNTING_ACCOUNT_CURRENCY_MISMATCH',
    'ACCOUNTING_SETTINGS_LOCKED', 'ACCOUNTING_CHART_TEMPLATE_IMMUTABLE'
  ]) {
    assert.match(migration, new RegExp(guard), `la migración define ${guard}`);
  }
  // Configuración por empresa con RLS forzada y política con la forma de la 135.
  assert.match(migration, /ALTER TABLE accounting_settings ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /ALTER TABLE accounting_settings FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /tenant_id = \(SELECT NULLIF\(current_setting\('app\.tenant_id', true\), ''\)::uuid\)/);
  // La plantilla no se presenta como obligación legal.
  assert.match(migration, /No es un catálogo exigido por ley/i);
  // Una sola implementación de la siembra, usada por la migración y por el alta.
  assert.match(source('src/modules/accounting/accounting.repository.ts'), /accounting_initialize_138\(/);
  assert.doesNotMatch(
    source('src/modules/accounting/accounting.repository.ts'),
    /INSERT INTO accounting_chart_of_accounts \(\s*tenant_id, code, name, account_type, normal_balance, description, created_by\s*\) VALUES/
  );
  // El rol runtime no escribe las plantillas globales.
  assert.match(
    readFileSync(new URL('../deployment/scripts/lib/runtime-privileges.sql', root), 'utf8'),
    /REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON accounting_chart_templates, accounting_chart_template_accounts/
  );
});
