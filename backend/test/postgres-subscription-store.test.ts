import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

async function context(client: PoolClient, tenantId: string) {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

test('PostgreSQL: compras SaaS son idempotentes, opacas y aisladas por tenant', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 1 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const migration = await client.query(
      `SELECT 1
         FROM schema_migrations
        WHERE version = 85
           OR (version >= 85 AND name = 'baseline_v' || version::text)
        LIMIT 1`
    );
    assert.equal(
      migration.rowCount,
      1,
      'Prepara el upgrade 085 o un baseline canónico posterior.'
    );

    const suffix = randomUUID().slice(0, 8);
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    await client.query(
      `INSERT INTO organizations (id,name,slug,currency,timezone) VALUES
       ($1,'Store A',$2,'DOP','America/Santo_Domingo'),
       ($3,'Store B',$4,'DOP','America/Santo_Domingo')`,
      [tenantA, `store-a-${suffix}`, tenantB, `store-b-${suffix}`]
    );

    const externalId = `google:${randomUUID()}`;
    const routeHash = 'b'.repeat(64);
    await context(client, tenantA);
    await client.query(
      `INSERT INTO subscription_purchase_events
       (tenant_id,provider,product_id,external_transaction_id,
        verification_hash,event_type,result_status)
       VALUES ($1,'GOOGLE_PLAY','pro_monthly',$2,$3,'PURCHASE','ACCEPTED')`,
      [tenantA, externalId, 'a'.repeat(64)]
    );
    await client.query(
      `INSERT INTO subscription_webhook_routes (provider,route_hash,tenant_id)
       VALUES ('GOOGLE_PLAY',$1,$2)`,
      [routeHash, tenantA]
    );

    await context(client, tenantB);
    const foreignEvents = await client.query(
      'SELECT id FROM subscription_purchase_events WHERE tenant_id = $1',
      [tenantA]
    );
    assert.equal(foreignEvents.rowCount, 0, 'RLS oculta eventos de otra empresa.');

    await client.query(
      `INSERT INTO subscription_webhook_routes (provider,route_hash,tenant_id)
       VALUES ('GOOGLE_PLAY',$1,$2)
       ON CONFLICT (provider,route_hash) DO NOTHING`,
      [routeHash, tenantB]
    );
    const route = await client.query<{ tenantId: string }>(
      `SELECT tenant_id AS "tenantId" FROM subscription_webhook_routes
       WHERE provider = 'GOOGLE_PLAY' AND route_hash = $1`,
      [routeHash]
    );
    assert.equal(route.rows[0]?.tenantId, tenantA, 'Un retry no reasigna el tenant.');

    await context(client, tenantA);
    await client.query('SAVEPOINT duplicate_event');
    await assert.rejects(
      client.query(
        `INSERT INTO subscription_purchase_events
         (tenant_id,provider,product_id,external_transaction_id,
          verification_hash,event_type,result_status)
         VALUES ($1,'GOOGLE_PLAY','pro_monthly',$2,$3,'RENEWAL','ACCEPTED')`,
        [tenantA, externalId, 'c'.repeat(64)]
      ),
      (error: unknown) => (error as { code?: string }).code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicate_event');
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
