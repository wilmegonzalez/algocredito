import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_TENANT_ROLES,
  OWNER_ONLY_GRANT_PERMISSIONS,
  PERMISSION_DEPENDENCIES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';
import { FISCAL_DOCUMENT_TYPES } from '../src/modules/fiscal/fiscal.logic.js';
import { OPTIONAL_MODULES } from '../src/modules/subscriptions/plan-limits.service.js';

const root = new URL('../', import.meta.url);
const source = (path: string) => readFileSync(new URL(path, root), 'utf8');
const migration = readFileSync(new URL('../database/algocredito_upgrade_142_dominican_tax_layer.sql', root), 'utf8');

test('capa fiscal (142): el catálogo de comprobantes del backend es el de la base', () => {
  const rows = [...migration.matchAll(/\('([BE]\d{2})', '([BE])', '([^']+)', '(SELLER|BUYER)', '([A-Z_]+)', (true|false), '([BE]\d{2})'\)/g)];
  const database = Object.fromEntries(rows.map((row) => [row[1], {
    series: row[2], name: row[3], issuer: row[4], kind: row[5], requiresCounterpartyId: row[6] === 'true', equivalent: row[7]
  }]));
  assert.deepEqual(database, FISCAL_DOCUMENT_TYPES);
  for (const code of ['E31', 'E32', 'E33', 'E34', 'E41', 'E43', 'E44', 'E45', 'E46', 'E47']) {
    assert.ok(database[code], `${code} preparado`);
  }
});

test('capa fiscal (142): permisos, dependencias y rutas', () => {
  const keys = ['fiscal.view', 'fiscal.manage', 'fiscal.documents.issue', 'fiscal.documents.void', 'fiscal.reports.export'];
  for (const key of keys) assert.ok(PERMISSION_KEYS.includes(key as never), key);
  for (const key of keys.slice(1)) {
    assert.ok(PERMISSION_DEPENDENCIES[key as never]!.includes('fiscal.view' as never), `${key} requiere fiscal.view`);
  }
  for (const key of ['fiscal.manage', 'fiscal.documents.void', 'fiscal.reports.export']) {
    assert.ok(OWNER_ONLY_GRANT_PERMISSIONS.includes(key as never), `${key} solo lo concede el propietario`);
  }
  const admin = DEFAULT_TENANT_ROLES.find((role) => role.code === 'ADMIN')!;
  assert.ok(!admin.permissions.includes('fiscal.reports.export'));
  const routes = source('src/modules/fiscal/fiscal.routes.ts');
  // Cuelga de /accounting: el módulo Contabilidad del plan lo cubre.
  const accounting = OPTIONAL_MODULES.find((module) => module.key === 'accounting')!;
  for (const match of routes.matchAll(/fiscalRouter\.(get|post|put|delete)\('([^']+)', (view|manage|issue|voiding|exporting),/g)) {
    assert.ok(accounting.matches.test(match[2]!), `${match[2]} dentro del módulo Contabilidad`);
  }
  assert.match(routes, /fiscalRouter\.put\('\/accounting\/fiscal\/profile', manage,/);
  assert.match(routes, /fiscalRouter\.post\('\/accounting\/fiscal\/reports\/:report\/exports', exporting,/);
  assert.match(routes, /fiscalRouter\.post\('\/accounting\/fiscal\/documents\/:documentId\/void', voiding,/);
  assert.match(routes, /fiscalRouter\.post\('\/accounting\/fiscal\/documents\/from-payment\/:paymentId', issue,/);
  const unguarded = [...routes.matchAll(/fiscalRouter\.(get|post|put|delete)\('([^']+)',\s*controller/g)];
  assert.deepEqual(unguarded.map((row) => row[2]), [], 'ninguna ruta sin permiso');
});

test('capa fiscal (142): no escribe en el mayor ni convierte cuentas en formatos', () => {
  const service = source('src/modules/fiscal/fiscal.service.ts') + source('src/modules/fiscal/fiscal.logic.ts');
  assert.doesNotMatch(service, /INSERT INTO accounting_|UPDATE accounting_|DELETE FROM accounting_/,
    'la capa fiscal solo lee el mayor');
  assert.doesNotMatch(service, /recordExplicitAccountingEvent|postFromComponents/);
  // Ningún código de cuenta ni UUID fijo: cuentas por mapeo o por rol.
  assert.doesNotMatch(service, /code\s*=\s*'\d{3,}'|'[0-9a-f]{8}-[0-9a-f]{4}-/);
  assert.doesNotMatch(migration, /INSERT INTO accounting_(journal|events|chart)/);
  // Solo el interés trae tratamiento por defecto; mora y cargos se configuran.
  const seeded = [...migration.matchAll(/INSERT INTO fiscal_charge_tax_rules[\s\S]*?SELECT p_tenant_id, '([A-Z_]+)'/g)].map((row) => row[1]);
  assert.deepEqual(seeded, ['INTEREST']);
  assert.match(migration, /'FINANCIAL_INTEREST_EXEMPT_ITBIS', 'ITBIS', 'EXEMPT'/);
  // El perfil del IR-2 no se decide solo.
  assert.match(migration, /ir2_statement_profile IS NULL OR ir2_statement_profile IN \('A1_B1', 'A2_B2'\)/);
  // Ni firma ni transmisión: el e-CF queda preparado, sin envío.
  assert.doesNotMatch(service, /xmldsig|SignedXml|ecf\.dgii\.gov\.do|fetch\(/i);
});
