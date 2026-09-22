import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { clientSchema } from '../src/shared/http/request-helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (relativePath: string) => readFileSync(
  path.join(root, relativePath),
  'utf8'
);

test('client CRUD remains permission guarded and duplicate lookup supports edit', () => {
  const routes = source('src/modules/customers/customers.routes.ts');
  assert.match(routes, /get\('\/clients', allowPermission\('clients\.view'\)/);
  assert.match(routes, /post\('\/clients', allowPermission\('clients\.create'\)/);
  assert.match(routes, /patch\('\/clients\/:id', allowPermission\('clients\.edit'\)/);
  assert.match(
    routes,
    /\/clients\/document-availability'[\s\S]*allowAnyPermission\('clients\.create', 'clients\.edit'\)/
  );
});

test('client optional fields and backend-owned validations remain authoritative', () => {
  const optional = clientSchema.parse({
    documentType: 'CEDULA',
    documentNumber: '',
    firstName: 'Ana',
    lastName: 'Pérez',
    phone: '8095550101',
    email: null,
    address: null
  });
  assert.equal(optional.documentNumber, '');
  assert.equal(optional.email, null);
  assert.equal(optional.address, null);

  const invalid = clientSchema.safeParse({
    documentType: 'PASSPORT',
    documentNumber: 'AB1234',
    firstName: 'Ana',
    lastName: 'Pérez',
    phone: '123',
    email: 'correo-invalido'
  });
  assert.equal(invalid.success, false);
  if (!invalid.success) {
    assert.ok(invalid.error.flatten().fieldErrors.phone?.length);
    assert.ok(invalid.error.flatten().fieldErrors.email?.length);
    assert.ok(invalid.error.flatten().fieldErrors.issuingCountry?.length);
  }
});

test('client 360 related resources share tenant and assigned-loan scope', () => {
  const documents = source('src/modules/documents/documents.service.ts');
  const timeline = source('src/modules/timeline/timeline.repository.ts');
  const loans = source('src/modules/loans/loans.service.ts');

  for (const value of [documents, timeline, loans]) {
    assert.match(value, /assigned_loan\.tenant_id = (?:clients|customer)\.tenant_id/);
    assert.match(value, /assigned_loan\.client_id = (?:clients|customer)\.id/);
    assert.match(value, /assigned_loan\.assigned_to = \$4/);
  }
  assert.match(documents, /document\.tenant_id = \$1/);
  assert.match(timeline, /tenant_id = \$1 AND id = \$2/);
  assert.match(loans, /loan\.tenant_id = \$1/);
});

test('duplicate document conflicts and database tenant isolation stay enforced', () => {
  const errors = source('src/core/http/error.middleware.ts');
  const migration = source('../algocredito-database/algocredito_upgrade_022_identity_clients_trial_limits.sql');
  const fullSchema = source('../algocredito-database/algocredito_full.sql');

  assert.match(errors, /CLIENT_DOCUMENT_ALREADY_REGISTERED/);
  assert.match(migration, /clients_tenant_document_key/);
  assert.match(fullSchema, /CREATE POLICY tenant_isolation ON public\.clients/);
});
