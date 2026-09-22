import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackError } from '../src/modules/subscriptions/algoback/algoback.errors.js';
import { purgeTenant } from './helpers/purge-tenant.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
test('AlgoBack P0: PostgreSQL real, runtime sin BYPASSRLS y dos tenants', { skip: !enabled }, async t => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { config } = await import('../src/core/config/environment.js');
  const persistence = await import('../src/modules/subscriptions/algoback/algoback.repository.js');
  const { AlgoBackBillingService } = await import('../src/modules/subscriptions/algoback/algoback.service.js');
  const role = await pool.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
  assert.deepEqual(role.rows[0], { rolsuper: false, rolbypassrls: false }, 'must run as real restricted runtime');
  const originalAuthority = config.SUBSCRIPTION_BILLING_AUTHORITY;
  const tenants = [randomUUID(), randomUUID()];
  const links: string[] = [];
  t.after(async () => {
    config.SUBSCRIPTION_BILLING_AUTHORITY = originalAuthority;
    const cleanup = await pool.connect();
    try { for (const tenant of tenants) await purgeTenant(cleanup, tenant); }
    finally { cleanup.release(); await pool.end(); }
  });
  const query = <T>(tenant: string, work: (sql: PoolClient) => Promise<T>) => withTenant(tenant, work);
  for (const tenant of tenants) {
    await query(tenant, async sql => {
      await sql.query(`INSERT INTO organizations(id,name,slug) VALUES ($1,'AlgoBack P0 test',$2)`, [tenant, `p0-${tenant}`]);
      const subscription = await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,
        billing_cycle,auto_renew,current_period_ends_at)
        SELECT $1,id,'ACTIVE','MONTHLY',true,CURRENT_DATE-1
          FROM plans WHERE code IN ('ESSENTIAL','STARTER')
         ORDER BY (code='ESSENTIAL') DESC LIMIT 1 RETURNING id,billing_authority`, [tenant]);
      // ESSENTIAL es el plan definitivo (110). El arnés de deployment
      // (algoback-p0.test.sh) restaura el baseline v106, anterior a esos
      // planes, y allí el de pago más bajo sigue siendo STARTER.
      assert.equal(subscription.rowCount, 1, 'la base no ofrece ningún plan de pago conocido');
      assert.equal(subscription.rows[0].billing_authority, 'LOCAL_LEGACY');
      // Test fixture only; P0 does not migrate real tenants.
      await sql.query("UPDATE subscriptions SET billing_authority='ALGOBACK' WHERE tenant_id=$1", [tenant]);
      const tenantLink = await sql.query(`INSERT INTO algoback_tenant_links(tenant_id,external_reference,
        algoback_tenant_id,provisioning_status) VALUES($1,$2,$3,'LINKED') RETURNING id`,
      [tenant, randomUUID(), Math.floor(Math.random() * 1_000_000_000) + 1]);
      const link = await sql.query(`INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,
        subscription_id,algoback_subscription_id,external_reference) VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [tenant, tenantLink.rows[0].id, subscription.rows[0].id, Math.floor(Math.random() * 1_000_000_000) + 1, randomUUID()]);
      links.push(link.rows[0].id);
    });
  }
  config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
  const calls: { key: string; body: string }[] = [];
  let mode: 'ok' | 'retry' | 'retryAlways' | 'invalid' | 'unauthorized' | 'wait' = 'ok';
  let releaseRemote: (() => void) | undefined;
  let remoteEntered: (() => void) | undefined;
  const client = new AlgoBackClient({ baseUrl: 'https://never-contact.invalid', apiKey: 'test_algoback_key_only',
    secret: 'test_algoback_hmac_secret_not_real_106', timeoutMs: 1000, maxRetries: 1, backoffMs: 1 }, {
    sleep: async () => {}, log: () => {},
    fetch: async (_url, init) => {
      const headers = new Headers(init?.headers);
      const key = headers.get('Idempotency-Key')!;
      const persisted = await query(tenants[0], sql => sql.query(
        'SELECT status,attempts FROM algoback_operations WHERE tenant_id=$1 AND idempotency_key=$2', [tenants[0], key]));
      assert.equal(persisted.rows[0].status, 'IN_FLIGHT');
      assert.ok(persisted.rows[0].attempts > 0, 'key and attempt committed BEFORE HTTP');
      calls.push({ key, body: String(init?.body) });
      if (mode === 'wait') { remoteEntered?.(); await new Promise<void>(resolve => { releaseRemote = resolve; }); }
      if (mode === 'retry') { mode = 'ok'; return Response.json({}, { status: 503 }); }
      if (mode === 'retryAlways') return Response.json({}, { status: 503, headers: { 'Retry-After': '2' } });
      if (mode === 'invalid') return Response.json({ success: true, token: 'never-store-this' });
      if (mode === 'unauthorized') return Response.json({ code: 'SECRET_ECHO_NOT_ALLOWED' }, { status: 401 });
      return Response.json({ success: true, data: { pago_id: 302, resultado: 'aprobado', token: 'never-store-this' } });
    }
  });
  const service = new AlgoBackBillingService(client);
  const prepare = (operationId = randomUUID()) => service.prepare({ operationId, tenantId: tenants[0],
    correlationId: randomUUID(), command: 'CHARGE_SUBSCRIPTION', subscriptionLinkId: links[0] });
  await t.test('RLS: SELECT/UPDATE/INSERT de las tres tablas; FKs compuestas y RESTRICT', async () => {
    const operation = await prepare();
    for (const table of ['algoback_tenant_links','algoback_subscription_links','algoback_operations']) {
      const visible = await query(tenants[1], sql => sql.query(`SELECT * FROM ${table} WHERE tenant_id=$1`, [tenants[0]]));
      assert.equal(visible.rowCount, 0);
      const changed = await query(tenants[1], sql => sql.query(`UPDATE ${table} SET updated_at=now() WHERE tenant_id=$1`, [tenants[0]]));
      assert.equal(changed.rowCount, 0);
      const unscoped = await pool.query(`SELECT * FROM ${table}`); assert.equal(unscoped.rowCount, 0);
    }
    await assert.rejects(query(tenants[1], sql => sql.query(`INSERT INTO algoback_tenant_links(tenant_id,external_reference)
      VALUES ($1,$2)`, [tenants[0], randomUUID()])), (e: {code:string}) => e.code === '42501');
    await assert.rejects(query(tenants[1], sql => sql.query(`INSERT INTO algoback_operations
      (id,tenant_id,subscription_link_id,command,fingerprint,idempotency_key,correlation_id)
      VALUES ($1,$2,$3,'CHARGE_SUBSCRIPTION',$4,$5,$6)`,
    [randomUUID(), tenants[1], links[0], 'a'.repeat(64), randomUUID(), randomUUID()])), (e: {code:string}) => e.code === '23503');
    await assert.rejects(query(tenants[0], sql => sql.query('DELETE FROM algoback_subscription_links WHERE id=$1', [links[0]])),
      (e: {code:string}) => e.code === '23503');
    await assert.rejects(service.execute(tenants[1], operation.id), (e: AlgoBackError) => e.code === 'ALGOBACK_OPERATION_NOT_FOUND');
  });
  await t.test('key persistida, retry idéntico, éxito repetible sin segundo cobro y auditoría', async () => {
    const row = await prepare(); mode = 'retry';
    assert.equal((await prepare(row.id)).idempotency_key, row.idempotency_key);
    const before = calls.length;
    assert.deepEqual(await service.execute(tenants[0], row.id), { paymentId: 302, outcome: 'APPROVED' });
    const replay = await service.execute(tenants[0], row.id);
    assert.deepEqual(replay, { paymentId: 302, outcome: 'APPROVED' });
    assert.deepEqual(calls.slice(before), [{ key: row.idempotency_key, body: '{}' }, { key: row.idempotency_key, body: '{}' }]);
    const stored = await query(tenants[0], sql => persistence.getOperation(sql, tenants[0], row.id));
    assert.equal(stored?.status, 'SUCCEEDED'); assert.equal(stored?.attempts, 2);
    assert.ok(!JSON.stringify(stored).includes('never-store-this'));
    const audit = await query(tenants[0], sql => sql.query('SELECT metadata FROM audit_logs WHERE entity_id=$1 ORDER BY created_at', [row.id]));
    assert.deepEqual(audit.rows.map(x => x.metadata.status), ['PENDING','IN_FLIGHT','SUCCEEDED']);
  });
  await t.test('identificadores externos y keys únicos incluso entre tenants', async () => {
    const first = await query(tenants[0], sql => sql.query('SELECT algoback_tenant_id FROM algoback_tenant_links'));
    await assert.rejects(query(tenants[1], sql => sql.query('UPDATE algoback_tenant_links SET algoback_tenant_id=$1',
      [first.rows[0].algoback_tenant_id])), (e: {code:string}) => e.code === '23505');
    const row = await prepare();
    await assert.rejects(query(tenants[1], sql => sql.query(`INSERT INTO algoback_operations
      (id,tenant_id,command,fingerprint,idempotency_key,correlation_id)
      VALUES($1,$2,'MARK_PAID',$3,$4,$5)`, [randomUUID(), tenants[1], 'b'.repeat(64), row.idempotency_key, randomUUID()])),
    (e: {code:string}) => e.code === '23505');
    await assert.rejects(pool.query(`INSERT INTO algoback_operations
      (id,tenant_id,command,fingerprint,correlation_id) VALUES($1,$2,'CREATE_CUSTOMER',$3,$4)`,
    [randomUUID(), tenants[0], 'c'.repeat(64), randomUUID()]), (e: {code:string}) => e.code === '42501');
  });
  await t.test('FAILED_RETRYABLE conserva key y respeta next_retry_at entre ejecuciones', async () => {
    const row = await prepare(); mode = 'retryAlways';
    await assert.rejects(service.execute(tenants[0], row.id), (e: AlgoBackError) => e.httpStatus === 503);
    const stored = await query(tenants[0], sql => persistence.getOperation(sql, tenants[0], row.id));
    assert.equal(stored?.status, 'FAILED_RETRYABLE'); assert.equal(stored?.idempotency_key, row.idempotency_key);
    const before = calls.length;
    await assert.rejects(service.execute(tenants[0], row.id), (e: AlgoBackError) => e.code === 'ALGOBACK_RETRY_NOT_DUE');
    assert.equal(calls.length, before);
    await query(tenants[0], sql => sql.query("UPDATE algoback_operations SET next_retry_at=now()-interval '1 second' WHERE id=$1", [row.id]));
    mode = 'ok'; await service.execute(tenants[0], row.id);
    assert.equal(calls.at(-1)?.key, row.idempotency_key);
  });
  await t.test('fingerprint mismatch y key mutable rechazados', async () => {
    const row = await prepare();
    await assert.rejects(service.prepare({ operationId: row.id, tenantId: tenants[0], correlationId: randomUUID(), command: 'MARK_PAID' }),
      (e: AlgoBackError) => e.code === 'ALGOBACK_FINGERPRINT_MISMATCH');
    await assert.rejects(query(tenants[0], sql => sql.query('UPDATE algoback_operations SET idempotency_key=$1 WHERE id=$2',
      [randomUUID(), row.id])), (e: {code:string}) => e.code === '23514');
  });
  await t.test('concurrencia: una sola ejecución remota; recuperación IN_FLIGHT conserva key', async () => {
    const row = await prepare(); mode = 'wait';
    const entered = new Promise<void>(resolve => { remoteEntered = resolve; });
    const first = service.execute(tenants[0], row.id);
    await entered;
    try {
      await assert.rejects(service.execute(tenants[0], row.id), (e: AlgoBackError) => e.code === 'ALGOBACK_OPERATION_IN_PROGRESS');
    } finally { releaseRemote!(); }
    await first; mode = 'ok';
    const interrupted = await prepare();
    await query(tenants[0], sql => persistence.claimOperation(sql, interrupted));
    await service.execute(tenants[0], interrupted.id);
    assert.equal(calls.at(-1)?.key, interrupted.idempotency_key);
  });
  await t.test('response incierta y 401 quedan en estados distintos; bloqueos contractuales sin HTTP', async () => {
    for (const [nextMode, expected] of [['invalid','RECONCILIATION_REQUIRED'], ['unauthorized','FAILED_TERMINAL']] as const) {
      mode = nextMode; const row = await prepare();
      await assert.rejects(service.execute(tenants[0], row.id));
      const stored = await query(tenants[0], sql => persistence.getOperation(sql, tenants[0], row.id));
      assert.equal(stored?.status, expected);
      const before = calls.length; await assert.rejects(service.execute(tenants[0], row.id));
      assert.equal(calls.length, before);
    }
    mode = 'ok'; const before = calls.length;
    for (const command of ['CREATE_CUSTOMER','MARK_PAID','CARD_REFUND','VOID_MANUAL_PAYMENT'] as const) {
      const row = await service.prepare({ operationId: randomUUID(), tenantId: tenants[0], correlationId: randomUUID(), command });
      assert.equal(row.status, 'RECONCILIATION_REQUIRED'); assert.equal(row.attempts, 0);
      if (command === 'MARK_PAID' || command === 'VOID_MANUAL_PAYMENT') assert.ok(row.idempotency_key);
      await assert.rejects(service.execute(tenants[0], row.id));
    }
    assert.equal(calls.length, before);
  });
  await t.test('motor web local ausente y autoridad global protege llamadas AlgoBack', async () => {
    const schema = await pool.query<{ version: number }>(
      'SELECT max(version)::int AS version FROM schema_migrations'
    );
    for (const relation of [
      'billing_payment_methods','billing_invoices','billing_charge_attempts',
      'billing_card_registrations'
    ]) {
      const result = await pool.query('SELECT to_regclass($1) AS relation', [`public.${relation}`]);
      if (schema.rows[0].version >= 109) assert.equal(result.rows[0].relation, null);
      else assert.ok(result.rows[0].relation, `v${schema.rows[0].version} conserva historia local`);
    }
    config.SUBSCRIPTION_BILLING_AUTHORITY = 'LOCAL';
    await assert.rejects(prepare(), (e: AlgoBackError) => e.code === 'ALGOBACK_AUTHORITY_REQUIRED');
    config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
  });
});
