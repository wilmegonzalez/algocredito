import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { documentCenterQuerySchema } from '../src/modules/operations/operations.schemas.js';
import { mobileCapabilitiesFor } from '../src/shared/mobile-capabilities.js';

test('document center validates search, filters and server pagination', () => {
  const value = documentCenterQuerySchema.parse({
    q: ' PRE-25 ', kind: 'LOAN_CONTRACT',
    status: 'PENDING_SIGNATURE', page: '2', limit: '25'
  });
  assert.deepEqual(value, {
    q: 'PRE-25', kind: 'LOAN_CONTRACT',
    status: 'PENDING_SIGNATURE', page: 2, limit: 25
  });
  assert.throws(() => documentCenterQuerySchema.parse({ kind: 'INTERNAL_FILE' }));
  assert.throws(() => documentCenterQuerySchema.parse({ limit: '500' }));
});

test('el centro deriva vencido del plazo y nunca lo guarda como estado', () => {
  const source = readFileSync(
    new URL('../src/modules/operations/document-center.service.ts', import.meta.url),
    'utf8'
  );
  // Vencido sale de comparar el plazo con la fecha operativa de la empresa.
  // Si alguien lo convirtiera en un estado guardado haría falta un proceso que
  // recorra la tabla escribiendo sobre documentos que respaldan dinero.
  assert.match(source, /signature_due_on\s*<\s*\$10::date/);
  assert.match(source, /tenantOperationalDate\(client, auth\.tenantId\)/);
  assert.doesNotMatch(source, /SET\s+status\s*=\s*'EXPIRED'/i);
  // Un contrato pasado de plazo deja de ofrecer la firma: la lista diría una
  // cosa y el botón haría otra.
  assert.ok(source.includes(
    'AND (contract.signature_due_on IS NULL\n'
    + '                    OR contract.signature_due_on >= $10::date)) AS "canSign"'
  ), 'canSign debe respetar el plazo de firma');
});

test('el rechazo exige motivo largo y deja evidencia auditable', async () => {
  const { contractRejectionSchema } = await import(
    '../src/modules/contracts/contracts.schemas.js'
  );
  assert.throws(() => contractRejectionSchema.parse({ reason: 'no' }));
  assert.throws(() => contractRejectionSchema.parse({ reason: '   ' }));
  assert.deepEqual(
    contractRejectionSchema.parse({ reason: '  El cliente desistió  ' }),
    { reason: 'El cliente desistió' }
  );
  // Nada más viaja en el cuerpo: quién y cuándo los pone el servidor, que es
  // el único que sabe la identidad real de la sesión.
  assert.throws(() => contractRejectionSchema.parse({
    reason: 'El cliente desistió', rejectedBy: 'otro-usuario'
  }));
});

test('rechazar un contrato guarda autor, fecha y motivo y lo audita', () => {
  const source = readFileSync(
    new URL('../src/modules/contracts/contracts.service.ts', import.meta.url),
    'utf8'
  );
  for (const fragmento of [
    "status = 'REJECTED'",
    'rejected_reason = $3',
    'rejected_at = CURRENT_TIMESTAMP',
    'rejected_by = $4',
    'LOAN_CONTRACT_REJECTED'
  ]) assert.ok(source.includes(fragmento), fragmento);
  // Solo se rechaza lo que está esperando: reescribir un contrato ya firmado
  // sería borrar historia financiera.
  assert.match(source, /if \(row\.status !== 'GENERATED'\) return \{ error: 'STALE' \}/);
  // Y firmar fuera de plazo tiene que estar cerrado por el mismo motivo.
  assert.match(source, /if \(due < today\) return \{ error: 'EXPIRED' \}/);
});

test('document module requires at least one canonical document permission', () => {
  for (const permission of [
    'clients.documents.view', 'loans.contracts.view', 'guarantees.view',
    'payments.view', 'employees.documents.view', 'payroll.view'
  ]) {
    assert.ok(
      mobileCapabilitiesFor([permission], null, false).modules.includes('documents'),
      permission
    );
  }
  assert.ok(!mobileCapabilitiesFor(['dashboard.view'], null, false)
    .modules.includes('documents'));
});

test('catalog returns canonical API routes and never storage paths', () => {
  const source = readFileSync(
    new URL('../src/modules/operations/document-center.service.ts', import.meta.url),
    'utf8'
  );
  for (const route of [
    '/api/client-documents/', '/api/loan-contracts/', '/api/loan-documents/',
    '/api/guarantee-documents/', '/api/payments/', '/api/employees/',
    '/api/payroll/periods/'
  ]) assert.match(source, new RegExp(route.replaceAll('/', '\\/')));
  assert.doesNotMatch(source, /AS "contentUrl"[^;]*storage_key/i);
  assert.match(source, /assignedPortfolioOnly\(req\)/);
  assert.match(source, /allowedBranchIds/);
});

test('employee file access is tenant scoped, authorized and audited', () => {
  const routes = readFileSync(
    new URL('../src/modules/employees/employees.routes.ts', import.meta.url), 'utf8'
  );
  const service = readFileSync(
    new URL('../src/modules/employees/employee-documents.service.ts', import.meta.url), 'utf8'
  );
  assert.match(routes, /documents\/:documentId\/content[\s\S]*employees\.documents\.view/);
  assert.match(service, /document\.tenant_id = \$1 AND document\.employee_id = \$2/);
  assert.match(service, /EMPLOYEE_DOCUMENT_DOWNLOADED/);
  assert.match(service, /EMPLOYEE_DOCUMENT_VIEWED/);
});
