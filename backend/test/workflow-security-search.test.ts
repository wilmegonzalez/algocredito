import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const workspaceRoot = path.resolve(backendRoot, '..');
const readBackend = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');
const readDatabase = (file: string) =>
  readFileSync(
    path.join(workspaceRoot, 'database', file),
    'utf8'
  );

const customerService = readBackend(
  'src/modules/customers/customers.service.ts'
);
const userService = readBackend('src/modules/users/users.service.ts');
// La consulta canónica del equipo vive en el repositorio: la comparten el
// listado y la respuesta de guardado, para que no puedan divergir.
const userRepository = readBackend('src/modules/users/users.repository.ts');
const searchService = readBackend('src/modules/search/search.service.ts');
const contractService = readBackend(
  'src/modules/contracts/contracts.service.ts'
);
const migration = readDatabase(
  'algocredito_upgrade_025_workflows_documents_search.sql'
);

test('reopening preserves rejection data and records both histories', () => {
  assert.match(customerService, /reopenedClientStatus\(current\.approval_status\)/);
  assert.match(customerService, /preservedRejection[\s\S]*review_notes/);
  assert.match(customerService, /action:\s*'REOPENED'/);
  assert.match(customerService, /'CLIENT_REOPENED'/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS client_approval_events/);
});

test('team administrative edits are tenant scoped and self elevation is blocked', () => {
  assert.match(userService, /membershipId === auth\.membershipId/);
  assert.match(userService, /current\.is_owner/);
  assert.match(userService, /WHERE m\.tenant_id = \$1 AND m\.id = \$2/);
  assert.match(userService, /ROLE_ESCALATION/);
  assert.match(userService, /usersRepository\.effectivePermissions/);
  assert.match(userService, /TARGET_HIGHER/);
  assert.ok(
    (userService.match(/usersRepository\.effectivePermissions/g) ?? []).length >= 2,
    'edición y reset deben comparar todos los roles del objetivo'
  );
  assert.match(userRepository, /COALESCE\(u\.given_name, u\.name\)/);
  assert.match(userRepository, /u\.username, u\.email/);
  assert.match(userRepository, /WHERE m\.tenant_id = \$1/);
});

test('el guardado del equipo devuelve la misma fila que el listado', () => {
  // Sin esto, el frontend sustituye la fila con menos datos de los que ya
  // tenía y sucursales, funciones operativas y estado de Caja desaparecen
  // hasta recargar el navegador.
  assert.match(userRepository, /export async function teamMembers/);
  const usages = userService.match(/usersRepository\.teamMembers\(/g) ?? [];
  assert.equal(usages.length, 3, 'listado, guardado y reintento idempotente deben usar la misma consulta');
  for (const field of [
    'primaryBranchName', 'branches', 'operationalType', 'cashierStatus',
    'officerStatus', 'businessOfficerStatus', 'cashierCode',
    'cashSessionStatus', 'roles', 'isActive'
  ]) {
    assert.match(userRepository, new RegExp(`"${field}"`), `falta ${field}`);
  }
});

test('global search is permission filtered, paginated and tenant scoped', () => {
  for (const permission of [
    'clients.view',
    'loans.view',
    'payments.view',
    'team.view'
  ]) {
    assert.match(searchService, new RegExp(
      `can\\('${permission.replace('.', '\\.')}\\'\\)`
    ));
  }
  for (const permission of ['cash.view', 'loans.create', 'payments.create']) {
    assert.match(searchService, new RegExp(`can\\('${permission.replace('.', '\\.')}\\'\\)`));
  }
  assert.match(searchService, /customer\.tenant_id = \$1/);
  assert.match(searchService, /loan\.tenant_id = \$1/);
  assert.match(searchService, /payment\.tenant_id = \$1/);
  assert.match(searchService, /membership\.tenant_id = \$1/);
  assert.match(searchService, /session\.tenant_id = \$1/);
  assert.match(searchService, /transfer\.tenant_id = \$1/);
  assert.match(searchService, /delivery\.tenant_id = \$1/);
  assert.match(searchService, /LIMIT \$7 OFFSET \$8/);
  // Nombres plegando acentos en ambos lados; dígitos para teléfono y cédula;
  // prefijo en mayúsculas para números de expediente.
  assert.match(searchService, /translate\(lower\(/);
  assert.match(searchService, /normalized_document_number LIKE \$5/);
  assert.match(searchService, /regexp_replace\(COALESCE\(customer\.phone, ''\), '\\\\D', '', 'g'\) LIKE \$3/);
  assert.match(searchService, /upper\(COALESCE\(customer\.client_code, ''\)\) LIKE \$4/);
  assert.match(searchService, /upper\(loan\.loan_number\) LIKE \$6/);
  assert.match(searchService, /upper\(payment\.receipt_number\) LIKE \$6/);
  assert.match(searchService, /upper\(COALESCE\(payment\.reference, ''\)\) LIKE \$6/);
  assert.match(searchService, /upper\(COALESCE\(identity\.cashier_code, ''\)\) LIKE \$6/);
  // The client query follows the same restrictive policy as the directory.
  // Loan and payment results retain their resource-specific portfolio predicate.
  assert.match(searchService, /\$7::boolean AND \$3::text IS NOT NULL/);
  assert.equal((searchService.match(/\$2::boolean = false OR loan\.assigned_to = \$3/g) ?? []).length, 2);
  const clientPolicy = readFileSync(new URL('../../database/algocredito_upgrade_232_client_access.sql', import.meta.url), 'utf8');
  assert.match(clientPolicy, /ON public\.clients AS RESTRICTIVE/);
  assert.match(clientPolicy, /l\.tenant_id = row_tenant AND l\.client_id = row_id AND l\.assigned_to = actor/);
  // Las acciones nunca se mandan sin permiso.
  assert.match(searchService, /can\('loans\.create'\) && row\.lifecycle === 'ACTIVE'/);
  assert.match(searchService, /can\('payments\.create'\) && PAYABLE_STATUSES\.has\(row\.status\)/);
  assert.match(customerService, /searched_loan\.loan_number ILIKE/);
});

test('legal documents are versioned and archived without physical deletion', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS loan_supporting_documents/);
  assert.match(migration, /UNIQUE \(tenant_id, loan_id, document_type, version\)/);
  assert.match(contractService, /LOAN_DOCUMENT_UPLOADED/);
  assert.match(contractService, /LOAN_CONTRACT_ARCHIVED/);
  assert.match(contractService, /LOAN_DOCUMENT_ARCHIVED/);
  assert.match(contractService, /SET is_archived = true/);
  assert.doesNotMatch(
    contractService,
    /DELETE FROM (?:loan_contracts|loan_supporting_documents)/
  );
  assert.match(
    contractService,
    /No se puede archivar el único contrato firmado de un préstamo desembolsado/
  );
});
