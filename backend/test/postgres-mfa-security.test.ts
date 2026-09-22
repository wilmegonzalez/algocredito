import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSchemaIncludes } from './helpers/schema-version.js';

test('PostgreSQL real has the MFA migration and forced tenant RLS', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async () => {
  const { pool, closeDatabase } = await import('../src/core/database/database.js');
  try {
    await assertSchemaIncludes(pool, 21);
    const policies = await pool.query(
      `SELECT c.relname, c.relforcerowsecurity,
              COUNT(p.policyname)::int AS policy_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       LEFT JOIN pg_policies p
         ON p.schemaname = n.nspname AND p.tablename = c.relname
       WHERE n.nspname = 'public'
         AND c.relname = ANY($1::text[])
       GROUP BY c.relname, c.relforcerowsecurity
       ORDER BY c.relname`,
      [['mfa_recovery_codes', 'mfa_preauth_challenges', 'security_notifications']]
    );
    assert.equal(policies.rowCount, 3);
    for (const row of policies.rows) {
      assert.equal(row.relforcerowsecurity, true);
      assert.ok(row.policy_count >= 1);
    }
  } finally {
    await closeDatabase();
  }
});
