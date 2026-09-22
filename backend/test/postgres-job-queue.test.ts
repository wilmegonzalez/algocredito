import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { assertSchemaIncludes } from './helpers/schema-version.js';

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

async function context(client: PoolClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT set_config('app.tenant_id', $1, false),
            set_config('app.branch_scope_enabled', 'true', false),
            set_config('app.branch_all', 'true', false),
            set_config('app.branch_ids', '', false)`,
    [tenantId]
  );
}

async function seedTenant(client: PoolClient): Promise<string> {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,'Cola',$2,'DOP','America/Santo_Domingo')`,
    [tenantId, `queue-${suffix}`]
  );
  await context(client, tenantId);
  return tenantId;
}

test('PostgreSQL: la cola no entrega el mismo trabajo dos veces', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 6 });
  const setup = await pool.connect();
  let tenantId = '';
  try {
    await assertSchemaIncludes(setup, 68);

    tenantId = await seedTenant(setup);
    for (let index = 0; index < 3; index += 1) {
      await setup.query(
        `INSERT INTO background_jobs (
           tenant_id, job_type, payload, idempotency_key
         ) VALUES ($1,'RECONCILIATION_SCAN','{}'::jsonb,$2)`,
        [tenantId, `scan-${index}-${tenantId}`]
      );
    }

    // Cinco workers piden a la vez tres trabajos. `SKIP LOCKED` reparte sin
    // que dos se lleven el mismo y sin que nadie espere.
    const workers = await Promise.all(
      Array.from({ length: 5 }, () => pool.connect())
    );
    try {
      const claimed = await Promise.all(
        workers.map(async (worker) => {
          await context(worker, tenantId);
          const result = await worker.query<{ id: string }>(
            `SELECT id FROM claim_background_job_068(
               $1::uuid, ARRAY['RECONCILIATION_SCAN']::text[]
             )`,
            [tenantId]
          );
          return result.rows[0]?.id ?? null;
        })
      );
      const taken = claimed.filter(Boolean) as string[];
      assert.equal(taken.length, 3, 'Se entregan exactamente los tres.');
      assert.equal(
        new Set(taken).size, 3,
        'Ningún trabajo se entrega a dos workers.'
      );
    } finally {
      workers.forEach((worker) => worker.release());
    }
  } finally {
    await setup.query(
      'DELETE FROM background_jobs WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM cash_settings WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM tenant_payment_methods WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM cash_registers WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM branches WHERE tenant_id = $1', [tenantId]
    ).catch(() => undefined);
    await setup.query(
      'DELETE FROM organizations WHERE id = $1', [tenantId]
    ).catch(() => undefined);
    setup.release();
    await pool.end();
  }
});

test('PostgreSQL: un trabajo fallido reintenta y acaba marcándose fallido', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const tenantId = await seedTenant(client);
    const job = await client.query<{ id: string }>(
      `INSERT INTO background_jobs (
         tenant_id, job_type, payload, idempotency_key, max_attempts
       ) VALUES ($1,'RECONCILIATION_SCAN','{}'::jsonb,$2,2)
       RETURNING id`,
      [tenantId, `retry-${tenantId}`]
    );
    const jobId = job.rows[0]!.id;

    // Primer intento fallido: vuelve a la cola con espera.
    await client.query(
      `SELECT claim_background_job_068($1::uuid, ARRAY['RECONCILIATION_SCAN']::text[])`,
      [tenantId]
    );
    const first = await client.query<{ status: string }>(
      'SELECT finish_background_job_068($1, false, NULL, $2) AS status',
      [jobId, 'fallo simulado']
    );
    assert.equal(first.rows[0]!.status, 'PENDING');
    const afterFirst = await client.query<{
      status: string; attempts: number; availableAt: Date; lastError: string;
    }>(
      `SELECT status, attempts, available_at AS "availableAt",
              last_error AS "lastError"
       FROM background_jobs WHERE id = $1`,
      [jobId]
    );
    assert.equal(afterFirst.rows[0]!.attempts, 1);
    assert.equal(afterFirst.rows[0]!.lastError, 'fallo simulado');
    assert.ok(
      afterFirst.rows[0]!.availableAt > new Date(),
      'El reintento espera antes de volver a estar disponible.'
    );

    // Agotado el segundo intento, queda fallido y ya no vuelve a la cola.
    await client.query(
      'UPDATE background_jobs SET available_at = CURRENT_TIMESTAMP WHERE id = $1',
      [jobId]
    );
    await client.query(
      `SELECT claim_background_job_068($1::uuid, ARRAY['RECONCILIATION_SCAN']::text[])`,
      [tenantId]
    );
    const second = await client.query<{ status: string }>(
      'SELECT finish_background_job_068($1, false, NULL, $2) AS status',
      [jobId, 'segundo fallo']
    );
    assert.equal(second.rows[0]!.status, 'FAILED');
    const finished = await client.query<{ finishedAt: Date | null }>(
      'SELECT finished_at AS "finishedAt" FROM background_jobs WHERE id = $1',
      [jobId]
    );
    assert.ok(finished.rows[0]!.finishedAt, 'Un trabajo fallido queda cerrado.');
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: la clave de idempotencia impide encolar dos veces lo mismo', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const tenantId = await seedTenant(client);
    await client.query(
      `INSERT INTO background_jobs (tenant_id, job_type, idempotency_key)
       VALUES ($1,'RECONCILIATION_SCAN','misma-peticion')`,
      [tenantId]
    );
    await client.query('SAVEPOINT duplicado');
    await assert.rejects(
      client.query(
        `INSERT INTO background_jobs (tenant_id, job_type, idempotency_key)
         VALUES ($1,'RECONCILIATION_SCAN','misma-peticion')`,
        [tenantId]
      ),
      (error: any) => error.code === '23505'
    );
    await client.query('ROLLBACK TO SAVEPOINT duplicado');

    // Otra empresa puede usar la misma clave sin colisionar.
    const other = await seedTenant(client);
    await client.query(
      `INSERT INTO background_jobs (tenant_id, job_type, idempotency_key)
       VALUES ($1,'RECONCILIATION_SCAN','misma-peticion')`,
      [other]
    );
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});

test('PostgreSQL: una alerta repetida no se duplica y reabre si vuelve', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    const tenantId = await seedTenant(client);
    const fingerprint = `STALE_CASH_SESSION:${tenantId}`;

    await client.query(
      `SELECT raise_operational_alert_068(
         $1, 'STALE_CASH_SESSION', 'CRITICAL',
         'Una jornada lleva días abierta', '{"count":1}'::jsonb, $2
       )`,
      [tenantId, fingerprint]
    );
    await client.query(
      `SELECT raise_operational_alert_068(
         $1, 'STALE_CASH_SESSION', 'CRITICAL',
         'Dos jornadas llevan días abiertas', '{"count":2}'::jsonb, $2
       )`,
      [tenantId, fingerprint]
    );

    const alert = await client.query<{
      count: number; occurrences: number; detail: { count: number };
    }>(
      `SELECT COUNT(*) OVER ()::int AS count, occurrences, detail
       FROM operational_alerts WHERE fingerprint = $1`,
      [fingerprint]
    );
    assert.equal(alert.rowCount, 1, 'El mismo problema no genera dos alertas.');
    assert.equal(alert.rows[0]!.occurrences, 2, 'Sube el contador.');
    assert.equal(
      alert.rows[0]!.detail.count, 2,
      'El detalle se actualiza al estado más reciente.'
    );

    // Resuelta y reaparecida: vuelve a abrirse.
    await client.query(
      `UPDATE operational_alerts
       SET status='RESOLVED', resolved_at=CURRENT_TIMESTAMP
       WHERE fingerprint = $1`,
      [fingerprint]
    );
    await client.query(
      `SELECT raise_operational_alert_068(
         $1, 'STALE_CASH_SESSION', 'CRITICAL',
         'Volvió a pasar', '{"count":3}'::jsonb, $2
       )`,
      [tenantId, fingerprint]
    );
    const reopened = await client.query<{ status: string; resolvedAt: Date | null }>(
      `SELECT status, resolved_at AS "resolvedAt"
       FROM operational_alerts WHERE fingerprint = $1`,
      [fingerprint]
    );
    assert.equal(
      reopened.rows[0]!.status, 'OPEN',
      'Una alerta cerrada que vuelve no pasa desapercibida.'
    );
    assert.equal(reopened.rows[0]!.resolvedAt, null);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await pool.end();
  }
});
