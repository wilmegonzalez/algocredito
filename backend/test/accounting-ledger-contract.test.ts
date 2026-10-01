import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_TENANT_ROLES,
  OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';
import { COMPONENT_PLAN } from '../src/modules/accounting/accounting-ledger.service.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');
const database = (path: string) => readFileSync(new URL(`../database/${path}`, root), 'utf8');

const routes = source('src/modules/accounting/accounting.routes.ts');
const guarded = (method: string, path: string, permission: string) => assert.match(
  routes,
  new RegExp(`accountingRouter\\.${method}\\(\\s*'${path.replace(/[/:]/g, (c) => `\\${c}`)}',\\s*allowPermission\\('${permission.replace(/\./g, '\\.')}'\\)`),
  `${method.toUpperCase()} ${path} exige ${permission}`
);

test('diario general (139): permisos para preparar, asentar y administrar períodos', () => {
  for (const key of ['accounting.view', 'accounting.journal.create', 'accounting.journal.post', 'accounting.period.manage']) {
    assert.ok(PERMISSION_KEYS.includes(key as never), key);
  }
  assert.ok(!PERMISSION_KEYS.includes('accounting.periods.manage' as never), 'el nombre anterior ya no existe');
  for (const key of ['accounting.journal.create', 'accounting.journal.post', 'accounting.period.manage']) {
    assert.deepEqual(PERMISSION_DEPENDENCIES[key as never], ['accounting.view']);
    assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes(key as never), `${key} solo lo concede el propietario`);
  }
  const admin = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN')!;
  assert.ok(!admin.permissions.includes('accounting.journal.post'));
  guarded('get', '/accounting/journal', 'accounting.view');
  guarded('get', '/accounting/journal-entries', 'accounting.view');
  guarded('post', '/accounting/journal-entries', 'accounting.journal.create');
  guarded('put', '/accounting/journal-entries/:manualEntryId', 'accounting.journal.create');
  guarded('post', '/accounting/journal-entries/:manualEntryId/cancel', 'accounting.journal.create');
  guarded('post', '/accounting/journal-entries/:manualEntryId/post', 'accounting.journal.post');
  guarded('post', '/accounting/journal-entries/:manualEntryId/reverse', 'accounting.journal.post');
  guarded('post', '/accounting/periods/:periodId/soft-close', 'accounting.period.manage');
  guarded('post', '/accounting/periods/:periodId/soft-reopen', 'accounting.period.manage');
  guarded('post', '/accounting/periods/:periodId/close', 'accounting.period.manage');
  // La migración renombra el permiso en los roles existentes.
  assert.match(database('algocredito_upgrade_139_accounting_journal_periods.sql'),
    /array_replace\(permissions, 'accounting\.periods\.manage', 'accounting\.period\.manage'\)/);
});

test('diario general (139): la base protege posteo, inmutabilidad y maker-checker', () => {
  const migration = database('algocredito_upgrade_139_accounting_journal_periods.sql');
  for (const guard of [
    'ACCOUNTING_MANUAL_ENTRY_SELF_POSTING', 'ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED',
    'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE', 'ACCOUNTING_OPENING_BALANCE_ACCOUNT_INVALID',
    'ACCOUNTING_ENTRY_NOT_BALANCED', 'accounting_line_debit_xor_credit_139', 'posted_by <> created_by'
  ]) {
    assert.ok(migration.includes(guard), guard);
  }
  // Ninguna cuenta guarda un saldo editable: el saldo sale de las líneas.
  assert.doesNotMatch(migration, /ADD COLUMN IF NOT EXISTS balance\b/);
  assert.match(migration, /SOFT_CLOSED/);
});

test('cartera devengada (140): permisos y rutas', () => {
  for (const key of ['accounting.accrual.run', 'accounting.provision.manage', 'accounting.charge_off.request', 'accounting.charge_off.approve']) {
    assert.ok(PERMISSION_KEYS.includes(key as never), key);
    assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes(key as never), `${key} solo lo concede el propietario`);
  }
  guarded('get', '/accounting/loan-policy', 'accounting.view');
  guarded('put', '/accounting/loan-policy', 'accounting.settings.manage');
  guarded('put', '/accounting/credit-loss-policy', 'accounting.provision.manage');
  guarded('post', '/accounting/loan-accounting/accrual-runs', 'accounting.accrual.run');
  guarded('post', '/accounting/loan-accounting/provision-runs', 'accounting.provision.manage');
  guarded('post', '/accounting/charge-offs', 'accounting.charge_off.request');
  guarded('post', '/accounting/charge-offs/:chargeOffId/approve', 'accounting.charge_off.approve');
  guarded('post', '/accounting/charge-offs/:chargeOffId/reject', 'accounting.charge_off.approve');
  guarded('get', '/accounting/reports/portfolio-reconciliation', 'accounting.view');
  guarded('get', '/accounting/reports/portfolio-reconciliation/loans/:loanId', 'accounting.view');
});

test('cartera devengada (140): el catálogo de componentes de Node es el de la base', () => {
  // La 144 redefine el catálogo (componentes de apertura): manda la última definición.
  const migration = database('algocredito_upgrade_144_accounting_close_adoption.sql');
  const block = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION accounting_component_role_140'), migration.indexOf(') AS r (component, role_code, direction, reversible)'));
  const rows = [...block.matchAll(/\('([A-Z_]+)', '([A-Z_]+)', '(DEBIT|CREDIT)', (true|false)\)/g)]
    .map((match) => [match[1], { role: match[2], direction: match[3], reversible: match[4] === 'true' }] as const);
  assert.ok(rows.length >= 50);
  const plan = Object.fromEntries(Object.entries(COMPONENT_PLAN).map(([component, value]) => [
    component, { role: value.role, direction: value.direction, reversible: Boolean(value.reversible) }
  ]));
  assert.deepEqual(plan, Object.fromEntries(rows));
  // El capital es siempre cartera, en cualquier hecho.
  for (const [component, value] of Object.entries(COMPONENT_PLAN)) {
    if (/PRINCIPAL/.test(component)) assert.equal(value.role, 'LOAN_PRINCIPAL_RECEIVABLE', component);
  }
  // Ningún día regulatorio fijo en el motor.
  const engine = source('src/modules/accounting/loan-accounting.service.ts') + source('src/modules/accounting/loan-accounting.logic.ts');
  assert.doesNotMatch(engine, /\b90\b/);
  // Cada hecho automático del motor lleva módulo, tipo, id de origen e idempotencia.
  assert.match(engine, /sourceType: 'loan_accounting_adjustment'/);
  assert.match(engine, /sourceType: 'loan_charge_off'/);
});
