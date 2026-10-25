import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';

test('3C.1: actual pool leases survive disconnect and tenant context remains transaction local', {
  skip: process.env.RUN_ADMISSION_POSTGRES_TEST !== '1'
}, async () => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  assert.equal(process.env.DB_ADMISSION_ENABLED, 'true');
  const { acquireClient, withTenant, databaseConnectionHealth, closeDatabase } = await import('../../src/core/database/connection.js');
  const { runWithRequestContext } = await import('../../src/core/http/request-context.js');
  const tenantA = randomUUID(), tenantB = randomUUID();
  const controller = new AbortController();
  let pending!: ReturnType<typeof acquireClient>;
  let first: Awaited<typeof pending> | undefined;
  try {
    runWithRequestContext({ requestId: 'admission-integration', abortSignal: controller.signal }, () => {
      pending = acquireClient(tenantA);
    });
    first = await pending;
    controller.abort();
    assert.equal(databaseConnectionHealth().admission.active, 1, 'Socket abort cannot return a live client');
    assert.equal((await first.query('SELECT 1 AS n')).rows[0].n, 1);
    const blocked = acquireClient(tenantA);
    await assert.rejects(blocked, { code: 'DATABASE_QUEUE_TIMEOUT' });
    first.release(); first = undefined;
    for (const tenant of [tenantA, tenantB]) {
      const observed = await withTenant(tenant, async sql => (await sql.query("SELECT current_setting('app.tenant_id') AS tenant")).rows[0].tenant);
      assert.equal(observed, tenant);
    }
    const clean = await acquireClient();
    try { assert.ok(!(await clean.query("SELECT current_setting('app.tenant_id',true) AS tenant")).rows[0].tenant); }
    finally { clean.release(); }
    const health = databaseConnectionHealth();
    assert.equal(health.admission.active, 0); assert.equal(health.admission.queued, 0);
    assert.equal(health.totalConnections, health.idleConnections);
  } finally { first?.release(); await closeDatabase(); }
});
