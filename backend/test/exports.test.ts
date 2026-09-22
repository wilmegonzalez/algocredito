import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  EXPORT_CATALOG,
  findExport,
  maskSensitive,
  toCsv
} from '../src/modules/exports/export-catalog.js';
import { hasQuery } from '../src/modules/exports/exports.repository.js';
import { PERMISSION_KEYS } from '../src/core/security/permissions.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');

test('cada exportación del catálogo tiene consulta y permiso reales', () => {
  const known = new Set<string>(PERMISSION_KEYS as readonly string[]);
  for (const item of EXPORT_CATALOG) {
    assert.ok(
      hasQuery(item.code),
      `${item.code} está en el catálogo pero no tiene consulta.`
    );
    assert.ok(
      known.has(item.permission),
      `${item.code} exige el permiso "${item.permission}", que no existe.`
    );
    assert.ok(item.inlineRowLimit > 0, `${item.code} debe tener tope de filas.`);
    assert.ok(item.columns.length > 0);
  }
});

test('sin permiso, el dato sensible se enmascara pero la columna se mantiene', () => {
  const columns = findExport('CLIENTS')!.columns;
  const rows = [{
    code: 'CLI-1', firstName: 'Ana', lastName: 'Pérez',
    documentNumber: '00112345678', phone: '8095550101',
    email: 'ana@example.test', branchName: 'Principal',
    status: 'ACTIVE', approvalStatus: 'APPROVED', createdAt: '2026-08-01'
  }];

  const masked = toCsv(columns, rows, false);
  assert.match(masked, /Documento/, 'La columna sigue apareciendo.');
  assert.doesNotMatch(masked, /00112345678/, 'La cédula completa no sale.');
  assert.match(masked, /5678/, 'Quedan los últimos dígitos para reconocerla.');
  assert.doesNotMatch(masked, /ana@example\.test/);

  const full = toCsv(columns, rows, true);
  assert.match(full, /00112345678/);
  assert.match(full, /ana@example\.test/);
});

test('el enmascarado no revela la longitud de datos muy cortos', () => {
  assert.equal(maskSensitive('8095550101'), '••••••0101');
  assert.equal(maskSensitive('abc'), '•••');
  assert.equal(maskSensitive(''), '');
  assert.equal(maskSensitive(null), '');
});

test('una celda no puede convertirse en fórmula al abrir el archivo', () => {
  const columns = [{ key: 'name', label: 'Nombre' }];
  const csv = toCsv(
    columns,
    [{ name: '=HYPERLINK("http://malo","clic")' }, { name: '+1+1' }],
    true
  );

  // El apóstrofo inicial impide que la hoja de cálculo lo evalúe.
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'\+1\+1"/);
});

test('las comillas del contenido no rompen el CSV', () => {
  const csv = toCsv(
    [{ key: 'name', label: 'Nombre' }],
    [{ name: 'Ana "La Jefa" Pérez' }],
    true
  );
  assert.match(csv, /"Ana ""La Jefa"" Pérez"/);
});

test('el CSV lleva BOM y punto y coma, como el resto de exportaciones', () => {
  const csv = toCsv([{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }], [], true);
  assert.ok(csv.startsWith('﻿'), 'Excel en español necesita el BOM.');
  assert.match(csv, /"A";"B"/);
});

test('las consultas filtran por empresa, sucursal y llevan tope', () => {
  const queries = source('src/modules/exports/exports.repository.ts');
  // Una exportación sin LIMIT cargaría la tabla entera en memoria.
  const limits = queries.match(/LIMIT \$4/g) ?? [];
  assert.equal(
    limits.length, EXPORT_CATALOG.length,
    'Cada consulta debe llevar su tope de filas.'
  );
  const tenantFilters = queries.match(/tenant_id = \$1/g) ?? [];
  assert.ok(tenantFilters.length >= EXPORT_CATALOG.length);
  const branchFilters = queries.match(/cardinality\(\$3::uuid\[\]\) = 0/g) ?? [];
  assert.equal(
    branchFilters.length, EXPORT_CATALOG.length,
    'Cada consulta debe respetar el alcance de sucursales.'
  );
});

test('toda exportación queda auditada con lo que salió', () => {
  const service = source('src/modules/exports/exports.service.ts');
  assert.match(service, /'DATA_EXPORTED'/);
  assert.match(service, /rows: rows\.length/);
  assert.match(service, /sensitiveIncluded: sensitive/);
  assert.match(service, /truncated/);
});

test('un recorte se avisa en el archivo, no se entrega en silencio', () => {
  const service = source('src/modules/exports/exports.service.ts');
  assert.match(service, /Resultado recortado en/);
});
