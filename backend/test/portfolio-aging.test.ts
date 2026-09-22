import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  agingLoansQuerySchema,
  updateAgingBucketsSchema
} from '../src/modules/portfolio-aging/portfolio-aging.schemas.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repository = readFileSync(
  path.join(
    root,
    'src/modules/portfolio-aging/portfolio-aging.repository.ts'
  ),
  'utf8'
);
const service = readFileSync(
  path.join(
    root,
    'src/modules/portfolio-aging/portfolio-aging.service.ts'
  ),
  'utf8'
);
const migration = readFileSync(
  path.join(
    root,
    '../algocredito-database/algocredito_upgrade_033_portfolio_aging.sql'
  ),
  'utf8'
);

test('aging ranges must be continuous, exhaustive and non-overlapping', () => {
  const valid = updateAgingBucketsSchema.safeParse({
    reason: 'Ajuste aprobado de la política de riesgo.',
    buckets: [
      { code: 'CURRENT', name: 'Al día', minDays: 0, maxDays: 0, sortOrder: 1 },
      { code: 'DAYS_1_15', name: '1 a 15 días', minDays: 1, maxDays: 15, sortOrder: 2 },
      { code: 'DAYS_16_PLUS', name: 'Más de 15 días', minDays: 16, maxDays: null, sortOrder: 3 }
    ]
  });
  assert.equal(valid.success, true);
  const overlap = updateAgingBucketsSchema.safeParse({
    reason: 'Configuración inválida para validar solapamiento.',
    buckets: [
      { code: 'CURRENT', name: 'Al día', minDays: 0, maxDays: 30, sortOrder: 1 },
      { code: 'OVERLAP', name: 'Solapado', minDays: 30, maxDays: null, sortOrder: 2 }
    ]
  });
  assert.equal(overlap.success, false);
});

test('aging filters validate pagination, money and dates', () => {
  assert.equal(agingLoansQuerySchema.safeParse({
    page: 1,
    limit: 25,
    minimumBalance: 10,
    maximumBalance: 100,
    dueFrom: '2026-07-01',
    dueTo: '2026-07-31'
  }).success, true);
  assert.equal(agingLoansQuerySchema.safeParse({
    page: 1,
    limit: 25,
    minimumBalance: 100,
    maximumBalance: 10
  }).success, false);
});

test('aging SQL uses confirmed allocations and the oldest outstanding due date', () => {
  assert.match(repository, /payment\.status = 'CONFIRMED'/);
  assert.match(
    repository,
    /MIN\(balance\.due_date\) FILTER \(\s*WHERE balance\.scheduled_remaining > 0/
  );
  assert.match(
    repository,
    /GREATEST\(\s*\$2::date - schedule\.oldest_pending_due_date,\s*0/
  );
  assert.match(repository, /loan\.tenant_id = \$1/);
  assert.match(repository, /LIMIT \$19::int OFFSET \$20::int/);
  assert.match(repository, /\$18::uuid IS NULL OR servicing_branch_id = \$18::uuid/);
  assert.doesNotMatch(repository, /SELECT loan\.\*/);
  assert.match(
    repository,
    /confirmed_disbursement\.operational_date\s+AS confirmed_disbursement_date/
  );
  assert.match(
    repository,
    /loan\.confirmed_disbursement_date AS disbursement_date/
  );
});

test('aging persistence is tenant isolated and snapshots are idempotent', () => {
  assert.match(migration, /FORCE ROW LEVEL SECURITY/g);
  assert.match(
    migration,
    /UNIQUE \(tenant_id, snapshot_date, loan_id\)/
  );
  assert.match(
    migration,
    /UNIQUE \(tenant_id, snapshot_date\)/
  );
  assert.match(migration, /version, name\)\s*VALUES \(33,/);
});

test('aging queries do not overlap on the same PostgreSQL client', () => {
  assert.doesNotMatch(
    service,
    /Promise\.all\(\[\s*repository\.bucketRows/
  );
});
