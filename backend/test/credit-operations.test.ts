import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(backendRoot, '..', '..');
const backend = (file: string) => readFileSync(path.join(backendRoot, file), 'utf8');
const frontend = (file: string) => readFileSync(
  path.join(workspaceRoot, 'outputs', 'algocredito-frontend', file),
  'utf8'
);
const database = (file: string) => readFileSync(
  path.join(workspaceRoot, 'outputs', 'algocredito-database', file),
  'utf8'
);

const loanService = backend('src/modules/loans/loans.service.ts');
const loanRepository = backend('src/modules/loans/loans.repository.ts');
const productService = backend('src/modules/products/products.service.ts');
const guaranteeService = backend('src/modules/guarantees/guarantees.service.ts');
const readinessService = backend('src/modules/loans/loan-readiness.service.ts');
const collectionService = backend('src/modules/collections/collections.service.ts');
const workoutService = backend('src/modules/workouts/workouts.service.ts');
const reversalService = backend(
  'src/modules/financial-operations/financial-operations.service.ts'
);
const paymentService = backend('src/modules/payments/payment-void.service.ts');
const migration = database(
  'algocredito_upgrade_026_loan_products_guarantees_collections_workouts.sql'
);
const permissions = backend('src/core/security/permissions.ts');

test('loan products are tenant scoped and every loan stores an immutable snapshot', () => {
  assert.match(productService, /WHERE tenant_id=\$1/);
  assert.match(
    loanService,
    /FROM loan_products[\s\S]*tenant_id\s*=\s*\$1[\s\S]*FOR SHARE/
  );
  assert.match(
    loanRepository,
    /product_snapshot[\s\S]*JSON\.stringify\(input\.productSnapshot\)/
  );
  assert.match(
    loanService,
    /minimumLoanAmount\s*=\s*Math\.max\([\s\S]*policy\.minimumLoanAmount[\s\S]*product\.minimumAmount/
  );
  assert.match(
    loanService,
    /maximumLoanAmount\s*=\s*Math\.min\([\s\S]*policy\.maximumLoanAmount[\s\S]*product\.maximumAmount/
  );
  assert.match(
    loanService,
    /data\.principal < minimumLoanAmount[\s\S]*data\.principal > maximumLoanAmount/
  );
  assert.match(loanService, /allowedFrequencies\.includes\(data\.frequency\)/);
  assert.match(migration, /UNIQUE \(tenant_id, id\)/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS loan_products_tenant_name_key/);
});

test('flat-interest products reuse backend schedule calculations including charges', () => {
  const schedule = generateSchedule({
    principal: 12_000,
    annualRate: 24,
    installments: 12,
    frequency: 'MONTHLY',
    firstPaymentDate: '2026-08-31',
    calculationMethod: 'FLAT_INTEREST',
    chargesAmount: 500
  });
  assert.equal(schedule.length, 12);
  assert.equal(schedule[0].totalAmount, 1740);
  assert.equal(schedule.at(-1)?.balanceAfter, 0);
  assert.equal(
    schedule.reduce((sum, item) => sum + item.interestAmount, 0),
    2880
  );
});

test('guarantees are assigned-portfolio and tenant scoped and block readiness when absent', () => {
  assert.match(guaranteeService, /tenant_id=\$1/);
  assert.match(guaranteeService, /assigned_to=\$4/);
  assert.match(guaranteeService, /SET is_active=false, archived_at=CURRENT_TIMESTAMP/);
  assert.match(readinessService, /requiredGuarantees/);
  assert.match(readinessService, /PRODUCT_GUARANTEES/);
  assert.match(readinessService, /validation_status='VALIDATED'/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS guarantee_documents/);
  assert.match(migration, /FOREIGN KEY \(tenant_id, file_id\)/);
});

test('collections use company operational date and offline idempotency', () => {
  assert.match(collectionService, /CURRENT_TIMESTAMP AT TIME ZONE \$2/);
  assert.match(collectionService, /AS "dueToday"/);
  assert.match(collectionService, /AS "clientsInArrears"/);
  assert.match(collectionService, /installment\.due_date < context\.operational_date/);
  assert.match(collectionService, /ON CONFLICT \(tenant_id, recorded_by, offline_id\)/);
  assert.match(collectionService, /assigned_to=\$4/);
  assert.match(migration, /UNIQUE \(tenant_id, recorded_by, offline_id\)/);
});

test('workouts preserve source terms and create a linked successor transactionally', () => {
  assert.match(workoutService, /previous_snapshot/);
  assert.match(workoutService, /proposed_schedule/);
  assert.match(workoutService, /predecessor_loan_id, workout_id/);
  assert.match(workoutService, /SET status='CANCELED'/);
  assert.match(workoutService, /INSERT INTO loan_guarantors/);
  assert.match(workoutService, /INSERT INTO loan_collateral/);
  assert.match(workoutService, /LOAN_WORKOUT_DOCUMENT_GENERATED/);
  assert.match(workoutService, /document_sha256/);
  assert.match(workoutService, /No puedes aprobar tu propia solicitud/);
  assert.doesNotMatch(workoutService, /UPDATE loans[\s\S]{0,200}principal\s*=/);
});

test('financial reversals create compensation and never delete confirmed operations', () => {
  assert.match(reversalService, /INSERT INTO financial_reversals/);
  assert.match(reversalService, /SET status='REVERSED'/);
  assert.match(reversalService, /SET is_active=false/);
  assert.match(paymentService, /INSERT INTO financial_reversals/);
  assert.match(migration, /UNIQUE \(tenant_id, operation_type, operation_id\)/);
  assert.doesNotMatch(reversalService, /DELETE FROM loan_disbursements/);
  assert.doesNotMatch(paymentService, /DELETE FROM payments/);
});

test('sensitive product, validation, workout and reversal grants stay owner controlled', () => {
  for (const permission of [
    'loan-products.manage',
    'guarantees.validate',
    'guarantees.archive',
    'workouts.approve',
    'workouts.apply',
    'financial.disbursements.reverse'
  ]) {
    assert.match(
      permissions,
      new RegExp(`OWNER_ONLY_GRANT_PERMISSIONS[\\s\\S]*'${permission.replace('.', '\\.')}'`)
    );
  }
});

test('global search is neutral to credential managers and remains functional', () => {
  // El buscador vive en su propio componente, montado por el shell.
  const shell = frontend('src/app/layout/app-shell.component.html');
  assert.match(shell, /<app-global-search \/>/);
  const template = frontend(
    'src/app/features/search/components/global-search.component.html'
  );
  const component = frontend(
    'src/app/features/search/components/global-search.component.ts'
  );
  for (const attribute of [
    'id="global-search"',
    'name="global-search"',
    'type="search"',
    'autocomplete="off"',
    'autocapitalize="off"',
    'spellcheck="false"',
    'inputmode="search"',
    'role="searchbox"',
    'data-1p-ignore',
    'data-lpignore="true"',
    'data-bwignore="true"'
  ]) {
    assert.ok(template.includes(attribute), `missing ${attribute}`);
  }
  assert.match(component, /debounceTime\(280\)/);
  assert.match(template, /\(keydown\)="onKeydown\(\$event\)"/);
  // El campo nunca insinúa credenciales: ningún gestor debe autocompletarlo.
  assert.doesNotMatch(
    template.match(/<input[\s\S]*?\/>/)?.[0] ?? '',
    /\b(?:username|email|login|password|credential)\b/i
  );
});
