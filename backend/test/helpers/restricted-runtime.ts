import assert from 'node:assert/strict';
import { Client, type PoolClient } from 'pg';
import { runTenantTransaction } from '../../src/core/database/connection.js';

export async function withRestrictedRuntime<T>(tenantId: string, work: (db: PoolClient) => Promise<T>) {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL, 'Se requiere el rol runtime del clúster desechable');
  const db = new Client({ connectionString: process.env.ACCOUNTS_RUNTIME_DATABASE_URL });
  await db.connect();
  try {
    return await runTenantTransaction(db, tenantId, work);
  } finally {
    await db.end();
  }
}
