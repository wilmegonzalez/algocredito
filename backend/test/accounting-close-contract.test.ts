import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_TENANT_ROLES,
  OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';
import { OPTIONAL_MODULES } from '../src/modules/subscriptions/plan-limits.service.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');
const migration = readFileSync(new URL('../database/algocredito_upgrade_144_accounting_close_adoption.sql', root), 'utf8');

test('cierre y adopción (144): permisos excepcionales solo los concede el propietario', () => {
  const keys = ['accounting.period.reopen', 'accounting.year_close', 'accounting.adoption.prepare',
    'accounting.adoption.approve', 'accounting.retention.manage'];
  for (const key of keys) {
    assert.ok(PERMISSION_KEYS.includes(key as never), key);
    assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes(key as never), `${key} solo lo concede el propietario`);
    assert.ok(PERMISSION_DEPENDENCIES[key as never]!.includes('accounting.view' as never), `${key} requiere accounting.view`);
  }
  for (const key of ['accounting.period.reopen', 'accounting.year_close']) {
    assert.ok(PERMISSION_DEPENDENCIES[key as never]!.includes('accounting.period.manage' as never), `${key} requiere gestionar períodos`);
  }
  // Ningún rol por defecto distinto del propietario reabre, cierra el año ni adopta.
  for (const role of DEFAULT_TENANT_ROLES.filter((item) => item.code !== 'OWNER')) {
    for (const key of keys) assert.ok(!role.permissions.includes(key as never), `${role.code} no trae ${key}`);
  }
});

test('cierre y adopción (144): rutas protegidas dentro del módulo Contabilidad', () => {
  const routes = source('src/modules/accounting-close/accounting-close.routes.ts');
  const accounting = OPTIONAL_MODULES.find((module) => module.key === 'accounting')!;
  const all = [...routes.matchAll(/accountingCloseRouter\.(get|post|put|delete)\('([^']+)', ([^,]+),/g)];
  assert.ok(all.length >= 18);
  for (const match of all) {
    assert.ok(accounting.matches.test(match[2]!), `${match[2]} dentro del módulo Contabilidad`);
    assert.notEqual(match[3]!.trim().startsWith('controller'), true, `${match[2]} sin permiso`);
  }
  const guard = (method: string, path: string, permission: string) =>
    assert.ok(all.some((row) => row[1] === method && row[2] === path && row[3]!.includes(`'${permission}'`)), `${method} ${path} ${permission}`);
  guard('post', '/accounting/year-end/closes', 'accounting.year_close');
  guard('post', '/accounting/year-end/closes/:id/reverse', 'accounting.year_close');
  guard('post', '/accounting/adoptions', 'accounting.adoption.prepare');
  guard('post', '/accounting/adoptions/:id/approve', 'accounting.adoption.approve');
  guard('post', '/accounting/adoptions/:id/replay', 'accounting.adoption.approve');
  guard('put', '/accounting/retention', 'accounting.retention.manage');
  // Reabrir un período cerrado es excepcional: permiso propio, no el de gestión.
  assert.match(source('src/modules/accounting/accounting.routes.ts'), /\/reopen',\s*[^)]*?allowPermission\('accounting\.period\.reopen'\)/);
});

test('cierre y adopción (144): la base es la autoridad del cierre, la adopción y la retención', () => {
  // Cierre anual: sin asientos ni hechos dentro de un ejercicio cerrado.
  assert.match(migration, /ACCOUNTING_FISCAL_YEAR_CLOSED/);
  assert.match(migration, /CREATE OR REPLACE TRIGGER accounting_entry_fiscal_year_guard_144 BEFORE INSERT ON accounting_journal_entries/);
  assert.match(migration, /CREATE OR REPLACE TRIGGER accounting_event_close_adoption_guard_144 BEFORE INSERT ON accounting_events/);
  // Maker-checker en la base.
  assert.match(migration, /approved_by <> prepared_by/);
  // Ningún saldo guardado: la apertura es un asiento, no un campo.
  assert.doesNotMatch(migration, /ADD COLUMN[^;]*balance/i);
  // La retención mínima es 10 años y solo se amplía.
  assert.match(migration, /minimum_years >= 10/);
  assert.match(migration, /retention_years BETWEEN 10 AND 50/);
  assert.match(migration, /NEW\.retention_years < OLD\.retention_years/);
  // Toda tabla nueva con datos de empresa lleva RLS forzada.
  const tables = [...migration.matchAll(/CREATE TABLE IF NOT EXISTS (accounting_[a-z_]+) \(\s*(?:id [^,]+,\s*)?tenant_id/g)].map((row) => row[1]!);
  assert.ok(tables.length >= 7, tables.join(', '));
  for (const table of tables) assert.match(migration, new RegExp(`'${table}'`), `${table} con política tenant_isolation`);
  // Nada de BYPASSRLS ni lecturas globales.
  assert.doesNotMatch(migration.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ''), /BYPASSRLS|SET row_security\s*=\s*off/i);
  // La limpieza de bitácora no borra decisiones contables ni fiscales. Desde la
  // 147 (AUD-08.2, autorizado por el usuario) la purga es la función acotada del
  // dueño del esquema y el job solo la invoca; el trigger 144 sigue vigente.
  assert.match(readFileSync(new URL('../database/algocredito_upgrade_147_audit_append_only.sql', root), 'utf8'),
    /FUNCTION audit_purge_expired_147[\s\S]*NOT \(action LIKE 'ACCOUNTING\\_%'/);
  assert.match(source('src/core/database/retention.service.ts'), /audit_purge_expired_147/);
});

test('cierre y adopción (144): el resultado del cierre no deforma el estado de resultados', () => {
  const reporting = source('src/modules/financial-reporting/financial-reporting.repository.ts')
    + source('src/modules/financial-reporting/financial-reporting.service.ts');
  assert.match(reporting, /operation_type <> 'FISCAL_YEAR_CLOSE'/);
  assert.match(reporting, /excludeClosing: true/);
});
