import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createAssignmentJobSchema,
  portfolioCriteriaSchema,
  portfolioPreviewSchema
} from '../src/modules/portfolio-management/portfolio-management.schemas.js';
import {
  criteriaParams,
  portfolioCriteriaSql
} from '../src/modules/portfolio-management/portfolio-management.repository.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = readFileSync(
  path.join(
    root,
    '../algocredito-database/algocredito_upgrade_034_portfolio_segmentation_assignments.sql'
  ),
  'utf8'
);
const routes = readFileSync(
  path.join(
    root,
    'src/modules/portfolio-management/portfolio-management.routes.ts'
  ),
  'utf8'
);
const worker = readFileSync(
  path.join(
    root,
    'src/modules/portfolio-management/portfolio-management-worker.service.ts'
  ),
  'utf8'
);
const service = readFileSync(
  path.join(
    root,
    'src/modules/portfolio-management/portfolio-management.service.ts'
  ),
  'utf8'
);

test('combined portfolio filters normalize ranges, arrays and dates', () => {
  const criteria = portfolioCriteriaSchema.parse({
    originalAmountMin: 1000,
    originalAmountMax: 5000,
    agingBucketCodes: ['DAYS_31_60'],
    productIds: ['11111111-1111-4111-8111-111111111111'],
    guaranteeMode: 'WITH',
    province: 'Santo Domingo',
    riskLevels: ['HIGH'],
    currencies: ['dop'],
    contactStatus: 'STALE',
    noManagementDays: 15
  });
  assert.deepEqual(criteria.currencies, ['DOP']);
  assert.equal(criteria.contactStatus, 'STALE');
  assert.equal(criteria.noManagementDays, 15);
  assert.equal(portfolioPreviewSchema.safeParse({
    criteria,
    page: 1,
    limit: 25
  }).success, true);
  assert.equal(portfolioCriteriaSchema.safeParse({
    principalBalanceMin: 500,
    principalBalanceMax: 100
  }).success, false);
  const blankMoney = portfolioCriteriaSchema.parse({
    originalAmountMin: '',
    principalBalanceMax: '  '
  });
  assert.equal(blankMoney.originalAmountMin, null);
  assert.equal(blankMoney.principalBalanceMax, null);
  assert.match(portfolioCriteriaSql, /cardinality\(\$12::text\[\]\)/);
  assert.match(portfolioCriteriaSql, /servicing_branch_id = \$34/);
  assert.match(
    portfolioCriteriaSql,
    /portfolio_selection\.disbursement_date >= \$27::date/
  );
});

test('criteria parameters preserve tenant and server operational date', () => {
  const criteria = portfolioCriteriaSchema.parse({});
  assert.equal(criteria.originalAmountMin, null);
  assert.equal(criteria.originalAmountMax, null);
  assert.equal(criteria.principalBalanceMin, null);
  assert.equal(criteria.principalBalanceMax, null);
  const params = criteriaParams(
    '11111111-1111-4111-8111-111111111111',
    '2026-07-30',
    false,
    '22222222-2222-4222-8222-222222222222',
    criteria
  );
  assert.equal(params.length, 36);
  assert.equal(params[0], '11111111-1111-4111-8111-111111111111');
  assert.equal(params[1], '2026-07-30');
  assert.equal(params[5], null);
  assert.equal(params[6], null);
  assert.equal(params[7], null);
  assert.equal(params[8], null);
});

test('assignment jobs require destination consistency and reason', () => {
  const base = {
    selectionMode: 'SELECTED',
    loanIds: ['11111111-1111-4111-8111-111111111111'],
    responsibleUserId: '22222222-2222-4222-8222-222222222222',
    startsOn: '2026-07-30',
    reason: 'Redistribución aprobada por supervisor.',
    idempotencyKey: 'test:portfolio:assignment:1'
  };
  assert.equal(createAssignmentJobSchema.safeParse({
    ...base,
    assignmentType: 'USER',
    targetId: null
  }).success, true);
  assert.equal(createAssignmentJobSchema.safeParse({
    ...base,
    assignmentType: 'TEAM',
    targetId: null
  }).success, false);
  assert.equal(createAssignmentJobSchema.safeParse({
    ...base,
    assignmentType: 'USER',
    targetId: '33333333-3333-4333-8333-333333333333'
  }).success, false);
});

test('database constraints protect tenant, idempotency and concurrent assignments', () => {
  assert.match(migration, /UNIQUE \(tenant_id, idempotency_key\)/);
  assert.match(migration, /loan_portfolio_assignments_one_active_idx/);
  assert.match(migration, /loan_portfolio_assignments_one_scheduled_idx/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/g);
  assert.match(migration, /FOREIGN KEY \(tenant_id, loan_id\)/);
  assert.match(migration, /version, name\)\s*VALUES \(34,/);
});

test('assignment routes require explicit backend permissions', () => {
  assert.match(routes, /allowPermission\('portfolio\.segments\.view'\)/);
  assert.match(routes, /allowPermission\('portfolio\.segments\.manage'\)/);
  assert.match(routes, /allowPermission\('portfolio\.targets\.manage'\)/);
  assert.match(routes, /allowPermission\('portfolio\.assign'\)/);
});

test('worker only opens tenant transactions for pending or due work', () => {
  assert.match(worker, /job\.status IN \('PENDING', 'PROCESSING'\)/);
  assert.match(worker, /assignment\.status = 'SCHEDULED'/);
  assert.match(worker, /AT TIME ZONE organization\.timezone/);
  assert.doesNotMatch(
    worker,
    /SELECT id FROM organizations WHERE is_active = true ORDER BY id/
  );
});

test('development diagnostics preserve context without logging search contents', () => {
  assert.match(service, /operation: 'portfolio-management\.preview'/);
  assert.match(service, /searchProvided: input\.criteria\.search\.length > 0/);
  assert.doesNotMatch(service, /search:\s*input\.criteria\.search/);
});
