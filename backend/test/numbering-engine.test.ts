import test from 'node:test';
import assert from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { withCommercialNumber } from '../src/modules/numbering/numbering.engine.js';
test('reserva después del registro y barrera de formato fuera del savepoint para conservar concurrencia', async () => {
  const calls: Array<{ sql: string; args?: unknown[] }> = [];
  const client = { query: async (sql: string, args?: unknown[]) => {
    calls.push({ sql, args });
    if (sql.includes('current_setting')) return { rows: [{ value: 'false' }] };
    if (sql.includes('MAX(')) return { rows: [{ max: null }] };
    return { rows: [], rowCount: 0 };
  } } as unknown as PoolClient;
  const result = await withCommercialNumber(client,'tenant-a','RECEIPTS','2026-10-16',async number=>{
    calls.push({sql:'ACTUAL_RECORD',args:[number]});return {id:'payment-id'};
  });
  assert.equal(result.result.id,'payment-id');
  assert.match(calls[0].sql,/pg_advisory_xact_lock_shared/);
  assert.ok(calls.findIndex(c=>c.sql==='ACTUAL_RECORD') < calls.findIndex(c=>c.sql.startsWith('INSERT INTO commercial_numbering_issues')));
  assert.deepEqual(calls.find(c=>c.sql==='ACTUAL_RECORD')?.args,['REC-2026-000001']);
});
