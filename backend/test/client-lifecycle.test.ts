import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  evaluateClientLifecycle,
  type ClientDependencies
} from '../src/modules/customers/client-lifecycle.rules.js';
import {
  reopenedClientStatus
} from '../src/modules/customers/client-workflow.service.js';
import {
  DEFAULT_TENANT_ROLES,
  grantsPermission
} from '../src/core/security/permissions.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const backend = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');
const database = (file: string) =>
  readFileSync(
    path.join(workspaceRoot, 'outputs', 'algocredito-database', file),
    'utf8'
  );
const frontend = (file: string) =>
  readFileSync(
    path.join(workspaceRoot, 'outputs', 'algocredito-frontend', file),
    'utf8'
  );

const emptyDependencies: ClientDependencies = {
  loans: 0,
  payments: 0,
  contracts: 0,
  identityDocuments: 0,
  collectionActions: 0,
  paymentPromises: 0,
  paymentAgreements: 0,
  guarantors: 0,
  collateralAssets: 0
};

const service = backend(
  'src/modules/customers/client-lifecycle.service.ts'
);
const routes = backend('src/modules/customers/customers.routes.ts');
const permissions = backend('src/core/security/permissions.ts');
const migration = database(
  'algocredito_upgrade_029_rejected_client_lifecycle.sql'
);
const angular = frontend('src/app/features/customers/pages/clients.page.ts');

test('rejected clients keep the existing reevaluation transition', () => {
  assert.deepEqual(reopenedClientStatus('REJECTED'), {
    approvalStatus: 'PENDING_APPROVAL',
    operationalStatus: 'INACTIVE'
  });
});

test('a rejected client without relations becomes eligible after retention', () => {
  const result = evaluateClientLifecycle({
    approvalStatus: 'REJECTED',
    isArchived: false,
    isAnonymized: false,
    retentionElapsed: true,
    retentionUntil: '2026-08-25',
    dependencies: emptyDependencies
  });
  assert.equal(result.canArchive, true);
  assert.equal(result.canAnonymize, true);
  assert.equal(result.canPurge, true);
  assert.deepEqual(result.destructiveReasons, []);
});

test('loans and documents independently block destructive actions', () => {
  const result = evaluateClientLifecycle({
    approvalStatus: 'REJECTED',
    isArchived: false,
    isAnonymized: false,
    retentionElapsed: true,
    retentionUntil: '2026-08-25',
    dependencies: {
      ...emptyDependencies,
      loans: 1,
      identityDocuments: 2
    }
  });
  assert.equal(result.canPurge, false);
  assert.match(result.destructiveReasons.join(' '), /préstamos/);
  assert.match(result.destructiveReasons.join(' '), /documentos de identidad/);
});

test('archive and restore are reversible but anonymization is not', () => {
  const archived = evaluateClientLifecycle({
    approvalStatus: 'REJECTED',
    isArchived: true,
    isAnonymized: false,
    retentionElapsed: true,
    retentionUntil: '2026-08-25',
    dependencies: emptyDependencies
  });
  assert.equal(archived.canArchive, false);
  assert.equal(archived.canRestore, true);
  const anonymized = evaluateClientLifecycle({
    approvalStatus: 'REJECTED',
    isArchived: true,
    isAnonymized: true,
    retentionElapsed: true,
    retentionUntil: '2026-08-25',
    dependencies: emptyDependencies
  });
  assert.equal(anonymized.canRestore, false);
  assert.equal(anonymized.canPurge, false);
});

test('backend owns permissions, tenant scope, reauthentication and concurrency', () => {
  assert.match(routes, /allowPermission\('clients\.archive'\)/);
  assert.match(routes, /allowPermission\('clients\.anonymize'\)/);
  assert.match(routes, /allowPermission\('clients\.purge'\)/);
  assert.match(permissions, /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*clients\.purge/);
  assert.match(service, /WHERE customer\.tenant_id=\$1 AND customer\.id=\$2/);
  assert.match(service, /FOR UPDATE OF customer/);
  assert.match(service, /bcrypt\.compare\(currentPassword/);
  assert.match(service, /databaseError\.code === '23503'/);
  const administrator = DEFAULT_TENANT_ROLES.find(
    (role) => role.code === 'ADMIN'
  );
  const collector = DEFAULT_TENANT_ROLES.find(
    (role) => role.code === 'COLLECTOR'
  );
  assert.equal(
    grantsPermission([...(administrator?.permissions ?? [])], 'clients.purge'),
    false
  );
  assert.equal(
    grantsPermission([...(collector?.permissions ?? [])], 'clients.archive'),
    false
  );
});

test('anonymization removes PII and purge retains a minimal tombstone', () => {
  for (const field of [
    'document_number=NULL',
    'email=NULL',
    'address=NULL',
    'occupation=NULL',
    'notes=NULL'
  ]) {
    assert.match(service, new RegExp(field));
  }
  // `normalized_email` y `normalized_document_number` son columnas generadas
  // a partir de las dos anteriores: se vacían solas. Asignarlas aborta la
  // anonimización entera con SQLSTATE 428C9, así que el UPDATE no debe
  // nombrarlas nunca.
  assert.doesNotMatch(service, /SET[^`]*normalized_email\s*=/);
  assert.doesNotMatch(service, /SET[^`]*normalized_document_number\s*=/);
  assert.match(service, /INSERT INTO client_lifecycle_tombstones/);
  assert.match(service, /personalDataRetained: false/);
  assert.match(migration, /operation IN \('ANONYMIZED', 'PURGED'\)/);
  assert.doesNotMatch(migration, /ON DELETE CASCADE[\s\S]*clients/i);
});

test('Angular shows backend eligibility reasons and irreversible confirmation', () => {
  // La confirmación destructiva vive en su propio diálogo, no en la página.
  const dialog = frontend(
    'src/app/features/customers/components/client-lifecycle-dialog.component.html'
  );
  assert.match(dialog, /lifecycle\.destructiveReasons/);
  assert.match(dialog, /ELIMINAR DEFINITIVAMENTE/);
  assert.match(dialog, /current-password/);
  assert.match(dialog, /Esta operación no puede deshacerse/);
});
