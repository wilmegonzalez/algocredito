import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  createGoalSchema,
  goalDetailQuerySchema,
  listGoalsQuerySchema,
  monthlyPeriod
} from '../src/modules/collection-goals/collection-goals.schemas.js';
import { createGoal } from '../src/modules/collection-goals/collection-goals.repository.js';
import {
  collectionGoalPercentage
} from '../src/modules/collection-goals/collection-goals.service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = readFileSync(
  path.join(
    root,
    'src/modules/collection-goals/collection-goals.repository.ts'
  ),
  'utf8'
);
const service = readFileSync(
  path.join(
    root,
    'src/modules/collection-goals/collection-goals.service.ts'
  ),
  'utf8'
);
const routes = readFileSync(
  path.join(
    root,
    'src/modules/collection-goals/collection-goals.routes.ts'
  ),
  'utf8'
);
const migration = readFileSync(
  path.join(
    root,
    '../algocredito-database/algocredito_upgrade_035_monthly_collection_goals.sql'
  ),
  'utf8'
);
const strictMonthMigration = readFileSync(
  path.join(
    root,
    '../algocredito-database/algocredito_upgrade_038_strict_monthly_goals.sql'
  ),
  'utf8'
);

const base = {
  name: 'Recuperación mensual',
  month: '2026-07',
  currency: 'dop',
  metricType: 'TOTAL_COLLECTED',
  targetValue: 100000,
  scopeType: 'ORGANIZATION',
  scopeUserId: null,
  scopeTargetId: null,
  segmentId: null,
  productId: null,
  geography: {},
  metricConfig: {},
  startsOn: '2026-07-01',
  endsOn: '2026-07-31',
  observations: '',
  status: 'DRAFT'
};

test('monthly goals normalize currency and enforce scope consistency', () => {
  const valid = createGoalSchema.parse(base);
  assert.equal(valid.currency, 'DOP');
  assert.deepEqual(valid.geography, {});
  assert.deepEqual(createGoalSchema.parse({
    ...base,
    geography: {
      province: '',
      municipality: '  ',
      sector: ''
    }
  }).geography, {});
  assert.equal(createGoalSchema.safeParse({
    ...base,
    scopeType: 'COLLECTOR',
    scopeUserId: null
  }).success, false);
  assert.equal(createGoalSchema.safeParse({
    ...base,
    scopeType: 'GEOGRAPHY',
    geography: {}
  }).success, false);
  assert.equal(createGoalSchema.safeParse({
    ...base,
    month: '2026-07',
    endsOn: '2026-08-01'
  }).success, false);
  assert.equal(createGoalSchema.safeParse({
    ...base,
    scopeType: 'BRANCH'
  }).success, false);
});

test('monthly periods are calendar dates for 28, 29, 30 and 31 day months', () => {
  assert.deepEqual(monthlyPeriod('2027-02'), {
    startsOn: '2027-02-01',
    endsOn: '2027-02-28'
  });
  assert.deepEqual(monthlyPeriod('2028-02'), {
    startsOn: '2028-02-01',
    endsOn: '2028-02-29'
  });
  assert.deepEqual(monthlyPeriod('2026-04'), {
    startsOn: '2026-04-01',
    endsOn: '2026-04-30'
  });
  assert.deepEqual(monthlyPeriod('2026-07'), {
    startsOn: '2026-07-01',
    endsOn: '2026-07-31'
  });
});

test('organization scope persists the exact empty geography required by PostgreSQL', async () => {
  let values: unknown[] = [];
  const client = {
    query: async (_statement: string, parameters: unknown[]) => {
      values = parameters;
      return { rows: [{ id: '11111111-1111-4111-8111-111111111111' }] };
    }
  };
  await createGoal(
    client as never,
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
    {
      ...createGoalSchema.parse(base),
      geography: {
        province: '',
        municipality: '',
        sector: ''
      }
    },
    {}
  );
  assert.equal(values[7], null);
  assert.equal(values[8], null);
  assert.equal(values[9], null);
  assert.equal(values[10], null);
  assert.equal(values[11], '{}');
});

test('count goals require integer targets and aging reduction requires buckets', () => {
  assert.equal(createGoalSchema.safeParse({
    ...base,
    metricType: 'PAYMENT_COUNT',
    targetValue: 10.5
  }).success, false);
  assert.equal(createGoalSchema.safeParse({
    ...base,
    metricType: 'AGING_BALANCE_REDUCTION'
  }).success, false);
  assert.equal(createGoalSchema.safeParse({
    ...base,
    metricType: 'AGING_BALANCE_REDUCTION',
    metricConfig: { agingBucketCodes: ['DAYS_31_60'] }
  }).success, true);
});

test('goal pagination and state filters are backend validated', () => {
  assert.equal(listGoalsQuerySchema.safeParse({
    month: '2026-07',
    status: 'ACTIVE',
    page: 1,
    limit: 25
  }).success, true);
  assert.equal(listGoalsQuerySchema.safeParse({
    month: '07-2026',
    status: 'ACTIVE',
    page: 0,
    limit: 1000
  }).success, false);
});

test('goal detail filters normalize legacy blanks and reject invalid values', () => {
  const empty = goalDetailQuerySchema.parse({
    responsibleUserId: '',
    search: '',
    status: '',
    channel: '',
    paymentType: '',
    from: '',
    to: '',
    unassignedOnly: 'false',
    page: '',
    limit: ''
  });
  assert.deepEqual(empty, {
    responsibleUserId: '',
    from: '',
    to: '',
    search: '',
    status: '',
    channel: '',
    paymentType: '',
    unassignedOnly: false,
    page: 1,
    limit: 25
  });
  assert.equal(goalDetailQuerySchema.safeParse({
    responsibleUserId: 'not-a-uuid'
  }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({ status: 'ACTIVE' }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({ channel: 'CRYPTO' }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({ paymentType: 'UNKNOWN' }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({ from: '30/07/2026' }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({
    from: '2026-07-31',
    to: '2026-07-01'
  }).success, false);
  assert.equal(goalDetailQuerySchema.safeParse({ limit: 101 }).success, false);
});

test('goal percentages preserve values above one hundred percent', () => {
  assert.equal(collectionGoalPercentage(50_000, 100_000), 50);
  assert.equal(collectionGoalPercentage(100_000, 100_000), 100);
  assert.equal(collectionGoalPercentage(125_000, 100_000), 125);
  assert.equal(collectionGoalPercentage(200_000, 100_000), 200);
  assert.equal(collectionGoalPercentage(100, 0), 0);
  assert.equal(createGoalSchema.safeParse({ ...base, targetValue: 0 }).success, false);
});

test('auditable detail qualifies payment status in every joined calculation', () => {
  assert.match(repository, /payment\.status AS payment_status/);
  assert.match(repository, /filtered\.payment_status = 'CONFIRMED'/);
  assert.match(repository, /filtered\.payment_status = 'VOIDED'/);
  assert.doesNotMatch(repository, /goal_context AS \(\s*SELECT goal\.\*/);
  assert.doesNotMatch(repository, /FILTER \(\s*WHERE status\s*=/);
  assert.doesNotMatch(repository, /CASE\s+WHEN status\s*=/);
  assert.doesNotMatch(repository, /WHERE status\s*=/);
});

test('results use confirmed payments, operational dates and exact allocations', () => {
  assert.match(repository, /payment\.status = 'CONFIRMED'/);
  assert.match(
    repository,
    /payment\.operational_date BETWEEN \$3::date AND \$4::date/
  );
  assert.match(repository, /SUM\(allocation\.principal_amount\)/);
  assert.match(repository, /SUM\(allocation\.interest_amount\)/);
  assert.match(repository, /SUM\(allocation\.late_fee_amount\)/);
  assert.match(repository, /payment\.status = 'VOIDED'/);
  assert.match(repository, /payment\.voided_at > \$6::timestamptz/);
  assert.doesNotMatch(
    repository,
    /payment\.created_at\s*>=\s*goal\.created_at/
  );
  assert.match(service, /goal\.startsOn/);
  assert.match(service, /goal\.endsOn/);
});

test('initial portfolio is immutable while payment attribution uses evidence from payment date', () => {
  assert.match(
    repository,
    /INSERT INTO collection_goal_portfolio_snapshots/
  );
  assert.match(
    repository,
    /history\.starts_on <= \$2::date/
  );
  assert.match(repository, /payment\.collected_by/);
  assert.match(repository, /historical_assignment\.responsible_user_id/);
  assert.match(repository, /payment\.collector_is_recorder/);
  assert.match(repository, /payment\.operational_date/);
  assert.match(repository, /resetDraftPortfolioSnapshot/);
  assert.match(service, /baselineLoanCount/);
  assert.match(service, /COLLECTION_GOAL_IMMUTABLE/);
});

test('closed results remain frozen and late changes become visible adjustments', () => {
  assert.match(service, /goal\.status === 'CLOSED'/);
  assert.match(service, /\.\.\.goal\.finalResult/);
  assert.match(repository, /late_posted/);
  assert.match(repository, /reversed_payments/);
  assert.match(repository, /outside_period/);
});

test('permissions, tenant RLS and idempotent snapshots are mandatory', () => {
  assert.match(routes, /allowPermission\('collection-goals\.view'\)/);
  assert.match(routes, /allowPermission\('collection-goals\.manage'\)/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/g);
  assert.match(
    migration,
    /UNIQUE \(tenant_id, goal_id, loan_id\)/
  );
  assert.match(
    migration,
    /UNIQUE \(tenant_id, goal_id, snapshot_date\)/
  );
  assert.match(migration, /version, name\)\s*VALUES \(35,/);
  assert.match(strictMonthMigration, /collection_goals_full_month_038/);
  assert.match(strictMonthMigration, /normalize_payment_attribution_038/);
  assert.match(strictMonthMigration, /version, name\)\s*VALUES \(38,/);
});
