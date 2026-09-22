import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_TENANT_ROLES } from '../src/core/security/permissions.js';
import { createLoanContractPdf, type ContractSnapshot } from '../src/modules/contracts/contract-pdf.service.js';
import { SecureFileError, validateSecureUpload } from '../src/shared/secure-file-storage.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const databaseRoot = path.join(workspaceRoot, 'outputs', 'algocredito-database');
const migration = readFileSync(
  path.join(databaseRoot, 'algocredito_upgrade_023_documents_contracts_disbursement.sql'),
  'utf8'
);
const lifecycle = readFileSync(
  path.join(backendRoot, 'src/modules/loans/loan-lifecycle.service.ts'),
  'utf8'
);
const documentService = readFileSync(
  path.join(backendRoot, 'src/modules/documents/documents.service.ts'),
  'utf8'
);
const contractService = readFileSync(
  path.join(backendRoot, 'src/modules/contracts/contracts.service.ts'),
  'utf8'
);
const auditRepository = readFileSync(
  path.join(backendRoot, 'src/modules/audit/audit.repository.ts'),
  'utf8'
);

test('secure uploads validate real bytes, MIME, extension and unsafe names', () => {
  const pdf = Buffer.from('%PDF-1.4\nsafe');
  const accepted = validateSecureUpload(pdf, 'identidad.pdf', 'application/pdf');
  assert.equal(accepted.mimeType, 'application/pdf');
  assert.equal(accepted.extension, 'pdf');
  assert.equal(accepted.sha256.length, 64);

  assert.throws(
    () => validateSecureUpload(pdf, 'identidad.png', 'image/png'),
    (error: unknown) =>
      error instanceof SecureFileError
      && error.code === 'MIME_TYPE_MISMATCH'
  );
  assert.throws(
    () => validateSecureUpload(pdf, '../identidad.pdf', 'application/pdf'),
    (error: unknown) =>
      error instanceof SecureFileError
      && error.code === 'INVALID_FILE_NAME'
  );
  assert.throws(
    () => validateSecureUpload(
      pdf,
      'identidad.pdf\r\nX-Test: injected',
      'application/pdf'
    ),
    (error: unknown) =>
      error instanceof SecureFileError
      && error.code === 'INVALID_FILE_NAME'
  );
  assert.throws(
    () => validateSecureUpload(Buffer.from('not an image'), 'x.jpg', 'image/jpeg'),
    (error: unknown) =>
      error instanceof SecureFileError
      && error.code === 'UNSUPPORTED_FILE_CONTENT'
  );
});

test('document persistence is versioned, tenant scoped and never exposes storage keys', () => {
  assert.match(documentService, /WHERE tenant_id = \$1/);
  assert.match(documentService, /is_active = false/);
  assert.match(documentService, /replaced_by/);
  assert.match(documentService, /CLIENT_DOCUMENT_(?:UPLOADED|REPLACED)/);
  assert.match(documentService, /CLIENT_DOCUMENT_DOWNLOADED/);
  assert.match(documentService, /LOAN_IDENTITY_DOCUMENT_ATTACHED/);
  assert.doesNotMatch(documentService, /res\.json\([^)]*storageKey/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(
    migration,
    /client_identity_documents_active_slot_key[\s\S]*WHERE is_active = true/
  );
});

test('collector defaults cannot modify loans, contracts, documents or disbursements', () => {
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  assert.ok(collector);
  for (const denied of [
    'clients.documents.upload',
    'loans.edit',
    'loans.approve',
    'loans.contracts.manage',
    'loans.disburse'
  ]) {
    assert.equal(collector.permissions.includes(denied as never), false);
  }
});

test('an explicitly authorized collector remains limited to assigned loans', () => {
  assert.match(
    lifecycle,
    /\(\$3::boolean = false OR (?:loan\.)?assigned_to = \$4\)/
  );
  assert.match(
    contractService,
    /\(\$3::boolean = false OR loan\.assigned_to = \$4\)/
  );
  assert.doesNotMatch(
    contractService,
    /assignedOnly\)[\s\S]{0,120}cartera asignada no permite generar contratos/
  );
});

test('loan disbursement is server-dated, transactional and idempotent', () => {
  assert.match(lifecycle, /CURRENT_TIMESTAMP AT TIME ZONE organization\.timezone/);
  assert.match(lifecycle, /pg_advisory_xact_lock/);
  assert.match(lifecycle, /idempotency_key/);
  assert.match(migration, /UNIQUE \(tenant_id, loan_id\)/);
  assert.match(lifecycle, /status !== 'READY_FOR_DISBURSEMENT'/);
  assert.match(lifecycle, /INSERT INTO installments[\s\S]*INSERT INTO loan_disbursements[\s\S]*SET status = 'DISBURSED'/);
  assert.doesNotMatch(lifecycle, /req\.body\.(?:disbursementDate|tenantId|status)/);
});

test('financial changes invalidate approval and supersede the current contract', () => {
  assert.match(lifecycle, /sensitiveChanged/);
  assert.match(lifecycle, /nextStatus[\s\S]*'PENDING_APPROVAL'/);
  assert.match(lifecycle, /status = 'SUPERSEDED'/);
  assert.match(lifecycle, /approvalInvalidated/);
  assert.match(lifecycle, /préstamo desembolsado no pueden modificarse directamente/i);
});

test('contract PDF is deterministic from its immutable snapshot', () => {
  const snapshot: ContractSnapshot = {
    contractNumber: 'CON-TEST',
    contractVersion: 1,
    generatedAt: '2026-07-26T12:00:00.000Z',
    operationalDate: '2026-07-26',
    renderedText: 'Contrato de prueba inmutable',
    company: { name: 'Empresa' },
    client: { name: 'Cliente' },
    loan: { number: 'PRE-1' },
    schedule: [{
      installmentNumber: 1,
      dueDate: '2026-08-26',
      principalAmount: 100,
      interestAmount: 10,
      totalAmount: 110,
      balanceAfter: 0
    }]
  };
  assert.deepEqual(createLoanContractPdf(snapshot), createLoanContractPdf(snapshot));
  assert.match(migration, /terms_snapshot jsonb NOT NULL/);
  assert.match(migration, /pdf_sha256 char\(64\) NOT NULL/);
  assert.match(migration, /UNIQUE \(tenant_id, loan_id, contract_version\)/);
  assert.doesNotMatch(contractService, /loan\.principal::float/);
});

test('contract PDF preserves the product name stored in the historical snapshot', () => {
  const base: ContractSnapshot = {
    contractNumber: 'CON-BRAND',
    contractVersion: 1,
    generatedAt: '2026-07-26T12:00:00.000Z',
    operationalDate: '2026-07-26',
    renderedText: 'Contrato de marca inmutable',
    company: {}, client: {}, loan: {}, schedule: []
  };
  const legacy = createLoanContractPdf(base);
  const explicitlyLegacy = createLoanContractPdf({
    /*
     * El nombre anterior, a propósito. Un contrato firmado antes del cambio
     * de marca no guardó `applicationName`, y su PDF tiene que seguir
     * saliendo byte a byte igual: su hash es lo que lo hace verificable.
     */
    ...base,
    applicationName: 'PrestaFlow'
  });
  const newBrand = createLoanContractPdf({
    ...base,
    applicationName: 'AlgoCredito'
  });

  assert.deepEqual(legacy, explicitlyLegacy);
  assert.notDeepEqual(legacy, newBrand);
  assert.match(contractService, /applicationName: config\.APP_DISPLAY_NAME/);
});

test('loan-specific audit reuses the general tenant audit log', () => {
  assert.match(auditRepository, /audit\.tenant_id = \$1/);
  assert.match(auditRepository, /audit\.metadata->>'loanId' = \$2::text/);
  assert.match(auditRepository, /audit\.entity_type = 'loan'/);
  assert.match(auditRepository, /ORDER BY audit\.created_at DESC/);
});
