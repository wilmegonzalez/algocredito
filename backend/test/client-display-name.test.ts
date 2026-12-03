import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientDisplayName, clientNameSql, clientSearchTextSql, clientSortSql } from '../src/shared/client-display-name.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'modules');

test('K0/K1: el nombre visible se compone en un solo lugar', () => {
  // Persona: nombre y apellido (como antes de K1). Empresa: su razón social.
  assert.equal(clientNameSql('c'), "COALESCE(c.legal_name, btrim(c.first_name || ' ' || c.last_name))");
  assert.equal(clientSearchTextSql('customer'),
    "concat_ws(' ', COALESCE(customer.legal_name, btrim(customer.first_name || ' ' || customer.last_name)), customer.trade_name, customer.document_number)");
  assert.equal(clientSortSql('c'), 'COALESCE(c.legal_name, c.last_name), c.first_name');
  assert.equal(clientDisplayName({ firstName: 'Distribuidora', lastName: '', legalName: ' Distribuidora Caribe, S.R.L. ' }),
    'Distribuidora Caribe, S.R.L.');
  assert.throws(() => clientNameSql('c; DROP TABLE clients'), /Alias SQL inválido/);
  assert.equal(clientDisplayName({ firstName: ' Ana ', lastName: 'Pérez' }), 'Ana Pérez');
  assert.equal(clientDisplayName({ firstName: 'Ana', lastName: null }), 'Ana');
  assert.equal(clientDisplayName({ firstName: undefined, lastName: undefined }), '');
});

/*
 * Guarda: ninguna consulta vuelve a unir nombre y apellido de un cliente por su
 * cuenta. Quedan fuera empleados y nómina (otra tabla), garantes y los módulos de
 * Cumplimiento en desarrollo, que adoptarán el mismo punto al integrarse.
 */
const ALLOWED = [/\/employees\//, /\/payroll\//, /\/compliance\//, /client-compliance\.service\.ts$/];
const NON_CLIENT_ALIASES = /\b(employee|empleado|entity|guarantor|g)\.first_name/;
const LEGACY = [
  /\b[a-z_]+\.first_name\s*\|\|\s*' '\s*\|\|\s*[a-z_]+\.last_name/,
  /concat_ws\(\s*' '\s*,\s*[a-z_]+\.first_name\s*,\s*[a-z_]+\.last_name\s*\)/,
  /\bfirst_name\s*\|\|\s*' '\s*\|\|\s*last_name\b/
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? files(full) : full.endsWith('.ts') ? [full] : [];
  });
}

test('K0: no quedan composiciones de nombre de cliente fuera del punto central', () => {
  const offenders: string[] = [];
  for (const file of files(root)) {
    if (ALLOWED.some((rule) => rule.test(file))) continue;
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      if (NON_CLIENT_ALIASES.test(line)) return;
      if (LEGACY.some((pattern) => pattern.test(line))) offenders.push(`${path.relative(root, file)}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('K0: el nombre central siempre se interpola, nunca queda como texto entre comillas', () => {
  const offenders: string[] = [];
  for (const file of files(root)) {
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
      if (/["']\$\{client(NameSql|SearchTextSql)\(/.test(line)) offenders.push(`${path.relative(root, file)}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});
