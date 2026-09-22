import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('node-postgres converts a PostgreSQL date into a Date object by default', () => {
  const parser = pg.types.getTypeParser(1082, 'text');
  assert.ok(parser('2026-10-25') instanceof Date);
});

test('payment rules receive date-only database values as YYYY-MM-DD text', () => {
  const source = readFileSync(
    path.join(
      root,
      'src',
      'modules',
      'payments',
      'payment-registration.service.ts'
    ),
    'utf8'
  );
  assert.match(source, /i\.due_date::text AS "dueDate"/);
  assert.match(source, /\(MIN\(i\.due_date\) FILTER \([\s\S]*?\)\)::text AS next_payment_date/);
  assert.doesNotMatch(source, /i\.due_date AS "dueDate"/);
});
