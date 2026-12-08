import assert from 'node:assert/strict';
import test from 'node:test';
import { runWithRequestContext, setRequestClientType } from '../src/core/http/request-context.js';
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
         set_config('app.branch_ids', $4, true),
         set_config('app.request_mobile_write', $5, true),
         set_config('app.client_scope', $6, true),
         set_config('app.client_actor', $7, true),
         set_config('app.client_scope_branches', $8, true),
         set_config('app.client_read_personal', $9, true)`,
    'PAYMENT_AND_RECEIPT_WORK',
    'COMMIT'
  ]);
  assert.deepEqual(queries[1]?.values, ['tenant-a', 'false', 'false', '', 'false', '', '', '', 'true']);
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

test('transaction sets the Mobile restriction only for authenticated write requests', async () => {
  const markers: unknown[] = [];
  const client = { async query(sql: string, values?: unknown[]) {
    if (sql.includes('app.request_mobile_write')) markers.push(values?.[4]);
    return { rows: [], rowCount: 0 };
  } };
  const run = () => runTenantTransaction(client as never, 'tenant', async () => undefined);
  for (const [channel, method] of [['mobile', 'POST'], ['mobile', 'GET'], ['web', 'POST']] as const) {
    await new Promise<void>((resolve, reject) => runWithRequestContext({ requestId: 'synthetic' }, () => {
      setRequestClientType(channel, method);
      void run().then(resolve, reject);
    }));
  }
  await run();
  assert.deepEqual(markers, ['true', 'false', 'false', 'false']);
});
