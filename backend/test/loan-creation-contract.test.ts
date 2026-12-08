import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loanSchema } from '../src/modules/loans/loans.schemas.js';
import {
  INSERT_LOAN_SQL,
  loanInsertValues
} from '../src/modules/loans/loans.repository.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..');
const serviceSource = readFileSync(
  path.join(backendRoot, 'src/modules/loans/loans.service.ts'),
  'utf8'
);
const routeSource = readFileSync(
  path.join(backendRoot, 'src/modules/loans/loans.routes.ts'),
  'utf8'
);
const loansPageSource = readFileSync(
  path.join(workspaceRoot, 'frontend/src/app/features/loans/pages/loans.page.ts'),
  'utf8'
);
const clientsPageSource = readFileSync(
  path.join(workspaceRoot, 'frontend/src/app/features/customers/pages/clients.page.ts'),
  'utf8'
);

test('client options require loan creation permission and tenant filtering', () => {
  assert.match(
    routeSource,
    /'\/loan-client-options'[\s\S]*allowPermission\('loans\.create'\)/
  );
  assert.match(serviceSource, /WHERE c\.tenant_id = \$1/);
  assert.match(serviceSource, /c\.status = 'ACTIVE'/);
  assert.match(serviceSource, /c\.approval_status = 'APPROVED'/);
  assert.match(serviceSource, /LIMIT \$6 OFFSET \$7/);
  assert.match(serviceSource,
    /c\.client_code,\s+CASE WHEN \(SELECT current_setting\('app\.client_read_personal', true\) IS DISTINCT FROM 'false'\)\s+THEN concat_ws\(' ', c\.document_number, c\.phone\) END/);
  assert.match(serviceSource, /c\.client_code AS "clientCode"/);
});

test('loan creation uses the database operational day rather than browser time', () => {
  assert.match(
    serviceSource,
    /CURRENT_TIMESTAMP AT TIME ZONE \$1[\s\S]*operationalDate/
  );
  assert.match(
    serviceSource,
    /CURRENT_TIMESTAMP AT TIME ZONE \$1[\s\S]*operationalDate/
  );
  assert.match(serviceSource, /planned_first_payment_date/);
  assert.match(INSERT_LOAN_SQL, /disbursement_date, first_payment_date,[\s\S]*NULL, NULL/);
  assert.doesNotMatch(serviceSource, /INSERT INTO installments/);
  assert.doesNotMatch(
    serviceSource,
    /data\.installmentCount, data\.frequency, data\.disbursementDate/
  );
  assert.doesNotMatch(loansPageSource, /new Date\s*\(/);
  assert.doesNotMatch(loansPageSource, /name="disbursementDate"/);
});

test('Angular reuses the loan form with debounced remote client search', () => {
  assert.match(loansPageSource, /debounceTime\(300\)/);
  assert.match(loansPageSource, /loanClientOptions\(/);
  assert.match(loansPageSource, /selectedClient/);
  /*
   * El acceso rápido a «asignar préstamo» vive en el listado de clientes; el
   * permiso que lo habilita sigue resolviéndose en la página. Desde que las
   * acciones de fila se agruparon en un menú, la acción se declara en el
   * componente y no en la plantilla: se comprueba donde está.
   */
  const clientsOverview = readFileSync(
    path.join(
      workspaceRoot,
      'frontend/src/app/features/customers/components/clients-overview.component.ts'
    ),
    'utf8'
  );
  assert.match(clientsOverview, /label: 'Asignar préstamo'/);
  assert.match(clientsOverview, /clientId: client\.id, returnTo: '\/clientes'/);
  assert.match(clientsPageSource, /session\.hasPermission\('loans\.create'\)/);
});

test('loan insert keeps calculation method and rate basis in separate parameters', () => {
  const values = loanInsertValues({
    tenantId: '00000000-0000-4000-8000-000000000001',
    productId: '00000000-0000-4000-8000-000000000002',
    productSnapshot: { version: 1 },
    calculationMethod: 'FLAT_INTEREST',
    policyVersionId: '00000000-0000-4000-8000-000000000003',
    policySnapshot: { currency: 'DOP' },
    clientId: '00000000-0000-4000-8000-000000000004',
    loanNumber: 'PRE-TEST',
    currency: 'DOP',
    principal: 1000,
    annualInterestRate: 20,
    interestRateBasis: 'FLAT_ANNUAL',
    installmentCount: 12,
    frequency: 'MONTHLY',
    plannedFirstPaymentDate: '2026-08-30',
    totalInterest: 200,
    totalPayable: 1200,
    purpose: null,
    guarantees: [],
    charges: [],
    status: 'PENDING_APPROVAL',
    createdBy: '00000000-0000-4000-8000-000000000005',
    assignedTo: null,
    branchId: '00000000-0000-4000-8000-000000000006',
    interestRateSource: 'OVERRIDE',
    interestRateAuthorizedBy: '00000000-0000-4000-8000-000000000007',
    interestRateOverrideReason: 'Cliente con historial de pago impecable.'
  });

  assert.equal(values.length, 27);
  assert.equal(values[3], 'FLAT_INTEREST');
  assert.equal(values[11], 'FLAT_ANNUAL');
  // El origen de la tasa y su autorización viajan aparte del resto: mezclarlos
  // con la tasa misma haría imposible distinguir una excepción autorizada de
  // un error de captura.
  assert.equal(values[24], 'OVERRIDE');
  assert.equal(values[25], '00000000-0000-4000-8000-000000000007');
  assert.equal(values[26], 'Cliente con historial de pago impecable.');
  assert.doesNotMatch(INSERT_LOAN_SQL, /CASE\s+WHEN\s+\$4/);
  assert.match(
    INSERT_LOAN_SQL,
    /annual_interest_rate,\s*interest_rate_basis,[\s\S]*\$10,\s*\$11,\s*\$12/
  );
  const used = [
    ...INSERT_LOAN_SQL.matchAll(/\$(\d+)/g)
  ].map((match) => Number(match[1]));
  assert.equal(Math.max(...used), 27);
  for (let placeholder = 1; placeholder <= 27; placeholder += 1) {
    assert.ok(used.includes(placeholder), `Falta $${placeholder}.`);
  }
});

test('loan input normalizes supported values and rejects ambiguous data', () => {
  const valid = loanSchema.parse({
    productId: '00000000-0000-4000-8000-000000000002',
    clientId: '00000000-0000-4000-8000-000000000004',
    principal: '1000.25',
    annualInterestRate: '20',
    installmentCount: '12',
    frequency: 'MONTHLY',
    disbursementDate: '',
    firstPaymentDate: '2026-08-30',
    purpose: null
  });
  assert.equal(valid.principal, 1000.25);
  assert.equal(valid.installmentCount, 12);
  assert.equal(valid.disbursementDate, undefined);
  assert.equal(valid.purpose, null);

  assert.throws(() => loanSchema.parse({
    ...valid,
    productId: ''
  }));
  assert.throws(() => loanSchema.parse({
    ...valid,
    productId: 'producto-invalido'
  }));
  assert.throws(() => loanSchema.parse({
    ...valid,
    principal: 'monto-invalido'
  }));
  assert.throws(() => loanSchema.parse({
    ...valid,
    firstPaymentDate: '30/08/2026'
  }));
});
