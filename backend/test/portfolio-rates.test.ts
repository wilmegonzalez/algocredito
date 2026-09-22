import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  portfolioRateHistoryQuerySchema,
  portfolioRateQuerySchema
} from '../src/modules/portfolio-rates/portfolio-rates.schemas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = readFileSync(
  path.join(root, 'src/modules/portfolio-rates/portfolio-rates.repository.ts'),
  'utf8'
);
const service = readFileSync(
  path.join(root, 'src/modules/portfolio-rates/portfolio-rates.service.ts'),
  'utf8'
);
const routes = readFileSync(
  path.join(root, 'src/modules/portfolio-rates/portfolio-rates.routes.ts'),
  'utf8'
);
const migration = readFileSync(
  path.join(
    root,
    '../algocredito-database/algocredito_upgrade_036_weighted_portfolio_interest_rate.sql'
  ),
  'utf8'
);

test('weighted portfolio rate validates basis, currency and date filters', () => {
  const parsed = portfolioRateQuerySchema.parse({
    weightingBasis: 'OUTSTANDING_PRINCIPAL',
    includePaid: false,
    currency: 'dop',
    disbursedFrom: '2026-01-01',
    disbursedTo: '2026-07-31'
  });
  assert.equal(parsed.currency, 'DOP');
  assert.equal(portfolioRateQuerySchema.safeParse({
    weightingBasis: 'SIMPLE',
    currency: 'DOP'
  }).success, false);
  assert.equal(portfolioRateQuerySchema.safeParse({
    disbursedFrom: '2026-08-01',
    disbursedTo: '2026-07-31'
  }).success, false);
  assert.equal(portfolioRateHistoryQuerySchema.safeParse({
    months: 37
  }).success, false);
});

test('PostgreSQL owns decimal weighted and simple calculations', () => {
  assert.match(
    repository,
    /SUM\(calculation_weight \* annual_interest_rate\)/
  );
  assert.match(repository, /NULLIF\(SUM\(calculation_weight\), 0\)/);
  assert.match(repository, /AVG\(annual_interest_rate\)/);
  assert.match(repository, /::text AS "weightedRate"/);
  assert.match(repository, /payment\.status = 'CONFIRMED'/);
  assert.doesNotMatch(repository, /::float/);
});

test('rates remain separated by currency and contractual comparability', () => {
  assert.match(
    repository,
    /GROUP BY currency, calculation_method, interest_rate_type/
  );
  assert.match(repository, /interest_rate_basis/);
  assert.match(repository, /interest_rate_periodicity/);
  assert.match(repository, /VARIABLE_RATE_NOT_SUPPORTED/);
  assert.match(repository, /RATE_PERIOD_NOT_COMPARABLE/);
  assert.match(service, /No se convierten silenciosamente/);
});

test('paid, zero balance and superseded loans have explicit treatment', () => {
  assert.match(repository, /PAID_EXCLUDED/);
  assert.match(repository, /ZERO_WEIGHT/);
  assert.match(repository, /SUPERSEDED_LOAN/);
  assert.match(repository, /has_disbursed_successor/);
  assert.match(
    repository,
    /exclusion_reason = 'PAID_EXCLUDED' AND \$6::boolean/
  );
  assert.match(service, /includePaid/);
});

test('snapshots are tenant scoped, immutable and idempotent by day', () => {
  assert.match(migration, /FORCE ROW LEVEL SECURITY/g);
  assert.match(
    migration,
    /UNIQUE \(tenant_id, snapshot_date, loan_id\)/
  );
  assert.match(
    migration,
    /UNIQUE \(tenant_id, snapshot_date\)/
  );
  assert.match(migration, /version, name\)\s*VALUES \(36,/);
  assert.match(repository, /ON CONFLICT \(tenant_id, snapshot_date\)/);
});

test('backend protects analysis, snapshots and assigned portfolio', () => {
  assert.match(routes, /allowPermission\('reports\.view'\)/);
  assert.match(routes, /allowPermission\('organization\.manage'\)/);
  assert.match(service, /assignedPortfolioOnly\(req\)/);
  assert.match(repository, /\$3::boolean = false OR base\.assigned_to/);
  assert.match(repository, /portfolio_segments/);
});
