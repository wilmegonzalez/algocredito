import assert from 'node:assert/strict';
import test from 'node:test';
import { runTenantTransaction } from '../src/core/database/database.js';

test('sets tenant context before work and commits all payment operations together', async () => {
  const queries: Array<{ sql: string; values?: unknown[]; }> = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      queries.push({ sql, values });
      return { rows: [], rowCount: 0 };
    }
  };

  const result = await runTenantTransaction(
    client as never,
    'tenant-a',
    async () => {
      queries.push({ sql: 'PAYMENT_AND_RECEIPT_WORK' });
      return 'ok';
    }
  );

  assert.equal(result, 'ok');
  // Empresa y alcance de sucursal viajan en una sola sentencia: una ida a la
  // base por transacción, no dos.
  assert.deepEqual(queries.map((item) => item.sql), [
    'BEGIN',
    `SELECT
         set_config('app.tenant_id', $1, true),
         set_config('app.branch_scope_enabled', $2, true),
         set_config('app.branch_all', $3, true),
         set_config('app.branch_ids', $4, true)`,
    'PAYMENT_AND_RECEIPT_WORK',
    'COMMIT'
  ]);
  assert.deepEqual(queries[1]?.values, ['tenant-a', 'false', 'false', '']);
});

test('rolls back payment, allocations and receipt when any critical step fails', async () => {
  const queries: string[] = [];
  const client = {
    async query(sql: string) {
      queries.push(sql);
      return { rows: [], rowCount: 0 };
    }
  };

  await assert.rejects(
    runTenantTransaction(client as never, 'tenant-b', async () => {
      queries.push('INSERT PAYMENT');
      queries.push('INSERT RECEIPT FAILED');
      throw new Error('receipt failure');
    }),
    /receipt failure/
  );
  assert.equal(queries.at(-1), 'ROLLBACK');
  assert.equal(queries.includes('COMMIT'), false);
});
