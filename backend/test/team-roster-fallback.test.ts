import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import {
  isTeamSchemaCompatibilityError,
  teamMembers
} from '../src/modules/users/users.repository.js';

test('team roster recovers from an optional schema mismatch inside its transaction', async () => {
  const statements: string[] = [];
  const expected = [{
    id: 'membership-1',
    userId: 'user-1',
    name: 'Ana Pérez',
    roleCode: 'ADMIN'
  }];
  const client = {
    async query(statement: string) {
      statements.push(statement);
      if (statement.includes('primary_branch.branch_id')) {
        throw Object.assign(new Error('optional column is missing'), {
          code: '42703'
        });
      }
      if (statement.includes('TEAM_MEMBER_COMPATIBILITY_QUERY')) {
        assert.fail('The SQL constant name must not leak into the query.');
      }
      if (statement.includes("u.name AS \"firstName\"")) {
        return { rows: expected };
      }
      return { rows: [] };
    }
  } as unknown as PoolClient;

  const members = await teamMembers(client, 'tenant-1');

  assert.deepEqual(members, expected);
  assert.match(statements[0], /SAVEPOINT team_member_full_projection/);
  assert.ok(statements.some((value) => /ROLLBACK TO SAVEPOINT/.test(value)));
  assert.ok(statements.some((value) => /u\.name AS "firstName"/.test(value)));
});

test('compatibility roster preserves effective permissions from additional roles', async () => {
  const source = await import('node:fs').then(({ readFileSync }) =>
    readFileSync(
      new URL('../src/modules/users/users.repository.ts', import.meta.url),
      'utf8'
    )
  );
  const compatibility = source.slice(
    source.indexOf('const teamMemberCompatibilityQuery'),
    source.indexOf('const TEAM_SCHEMA_COMPATIBILITY_CODES')
  );
  assert.match(compatibility, /membership_effective_permissions_058\(m\.tenant_id,m\.id\) AS permissions/);
  assert.match(compatibility, /membership_effective_permissions_058\(m\.tenant_id,m\.id\) AS "effectivePermissions"/);
  assert.match(compatibility, /membership_is_owner_237\(m\.tenant_id,m\.id\)/);
  assert.doesNotMatch(compatibility, /r\.permissions\) AS permissions/);
});

test('team roster does not hide non-schema database errors', async () => {
  const client = {
    async query(statement: string) {
      if (statement.includes('primary_branch.branch_id')) {
        throw Object.assign(new Error('database unavailable'), { code: '08006' });
      }
      return { rows: [] };
    }
  } as unknown as PoolClient;

  await assert.rejects(
    () => teamMembers(client, 'tenant-1'),
    (error: unknown) => (
      error instanceof Error
      && (error as Error & { code?: string }).code === '08006'
    )
  );
});

test('only undefined schema objects qualify for compatibility mode', () => {
  assert.equal(isTeamSchemaCompatibilityError({ code: '42P01' }), true);
  assert.equal(isTeamSchemaCompatibilityError({ code: '42703' }), true);
  assert.equal(isTeamSchemaCompatibilityError({ code: '42883' }), true);
  assert.equal(isTeamSchemaCompatibilityError({ code: '42501' }), false);
  assert.equal(isTeamSchemaCompatibilityError(new Error('unknown')), false);
});
