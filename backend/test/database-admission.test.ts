import assert from 'node:assert/strict';
import test from 'node:test';
import { FairDatabaseAdmission } from '../src/core/database/admission.js';

test('3C.1: bounded admission refuses overflow before borrowing a database client', async () => {
  const gate = new FairDatabaseAdmission({ active: 2, perTenant: 1, queued: 2, queuedPerTenant: 1, waitMs: 1000 });
  const a = await gate.acquire('a');
  const pending = gate.acquire('a');
  await assert.rejects(gate.acquire('a'), { code: 'DATABASE_TENANT_BUSY' });
  const b = await gate.acquire('b');
  const c = gate.acquire('c');
  await assert.rejects(gate.acquire('d'), { code: 'DATABASE_QUEUE_FULL' });
  assert.equal(gate.snapshot().active, 2);
  a.release(); (await pending).release(); b.release(); (await c).release();
  assert.equal(gate.snapshot().active, 0); assert.equal(gate.snapshot().queued, 0);
  assert.equal(gate.snapshot().trackedTenants, 0);
});

test('3C.1: a busy tenant never blocks another tenant with an available slot', async () => {
  const gate = new FairDatabaseAdmission({ active: 2, perTenant: 1, queued: 4, queuedPerTenant: 2, waitMs: 1000 });
  const a = await gate.acquire('a'); const a2 = gate.acquire('a');
  const b = await gate.acquire('b'); const c = gate.acquire('c');
  b.release(); const c1 = await c;
  assert.equal(gate.snapshot().active, 2);
  c1.release(); a.release(); (await a2).release();
  assert.equal(gate.snapshot().trackedTenants, 0);
});

test('3C.1: timeout, queued cancellation and duplicate release do not leak permits', async () => {
  const gate = new FairDatabaseAdmission({ active: 1, perTenant: 1, queued: 2, queuedPerTenant: 2, waitMs: 20 });
  const first = await gate.acquire('a');
  const controller = new AbortController(); const cancelled = gate.acquire('b', controller.signal);
  controller.abort(); await assert.rejects(cancelled, { code: 'DATABASE_REQUEST_ABORTED' });
  await assert.rejects(gate.acquire('c'), { code: 'DATABASE_QUEUE_TIMEOUT' });
  assert.equal(gate.snapshot().queued, 0);
  first.release(); first.release();
  assert.equal(gate.snapshot().active, 0);
  const next = await gate.acquire('c'); next.release();
  assert.equal(gate.snapshot().trackedTenants, 0);
});
