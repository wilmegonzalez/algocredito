import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg, { type PoolClient } from 'pg';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * La bandeja de notificaciones conserva las 100 más recientes de cada
 * persona. Se comprueba contra PostgreSQL real porque lo que importa es que
 * la poda respete el aislamiento por empresa y no toque nada más.
 */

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

async function seedTenant(client: PoolClient, label: string) {
  const suffix = randomUUID().slice(0, 8);
  const tenantId = randomUUID();
  const ownerId = randomUUID();
  const otherUserId = randomUUID();
  const roleId = randomUUID();

  await client.query(
    `INSERT INTO organizations (id,name,slug,currency,timezone)
     VALUES ($1,$2,$3,'DOP','America/Santo_Domingo')`,
    [tenantId, `Avisos ${label}`, `avisos-${label}-${suffix}`]
  );
  await context(client, tenantId);
  await client.query(
    `INSERT INTO users (id,name,username,email,password_hash) VALUES
     ($1,'Propietario',$2,$3,'integration-test'),
     ($4,'Compañero',$5,$6,'integration-test')`,
    [
      ownerId, `avisos-owner-${suffix}`, `avisos-owner-${suffix}@example.test`,
      otherUserId, `avisos-peer-${suffix}`, `avisos-peer-${suffix}@example.test`
    ]
  );
  const memberRoleId = randomUUID();
  await client.query(
    `INSERT INTO roles (id,tenant_id,code,name,permissions,is_system,is_owner)
     VALUES ($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true),
            ($3,$2,'ADMIN','Administrador',
             ARRAY['notifications.view']::text[],true,false)`,
    [roleId, tenantId, memberRoleId]
  );
  // Solo hay un propietario por empresa; el compañero va con otro rol.
  await client.query(
    `INSERT INTO memberships (tenant_id,user_id,role,role_id)
     VALUES ($1,$2,'OWNER',$3),($1,$4,'ADMIN',$5)`,
    [tenantId, ownerId, roleId, otherUserId, memberRoleId]
  );
  return { tenantId, ownerId, otherUserId };
}

async function seedNotifications(
  client: PoolClient,
  tenantId: string,
  userId: string,
  count: number
) {
  // Cada aviso nace de un evento del buzón, igual que en producción.
  await client.query(
    `WITH outbox AS (
       INSERT INTO notification_outbox (
         tenant_id, event_type, aggregate_type, title, body,
         metadata, deduplication_key
       )
       SELECT $1, 'PAYMENT_RECEIVED', 'payment', 'Aviso ' || serie, 'Cuerpo',
              '{}'::jsonb, $4 || '-' || serie
       FROM generate_series(1, $3::int) AS serie
       RETURNING id, title
     )
     INSERT INTO notifications (
       tenant_id, recipient_user_id, outbox_id, event_type, title, body,
       metadata, created_at
     )
     SELECT $1, $2, outbox.id, 'PAYMENT_RECEIVED', outbox.title, 'Cuerpo',
            '{}'::jsonb,
            CURRENT_TIMESTAMP
              - (split_part(outbox.title, ' ', 2)::int * interval '1 minute')
     FROM outbox`,
    [tenantId, userId, count, randomUUID()]
  );
}

async function countFor(
  client: PoolClient, tenantId: string, userId: string
): Promise<number> {
  const result = await client.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM notifications
     WHERE tenant_id = $1 AND recipient_user_id = $2`,
    [tenantId, userId]
  );
  return result.rows[0]?.total ?? 0;
}

test('PostgreSQL: la bandeja conserva las 100 más recientes por persona', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 2 });
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await assertSchemaIncludes(client, 75);

    const alpha = await seedTenant(client, 'a');
    await seedNotifications(client, alpha.tenantId, alpha.ownerId, 130);
    await seedNotifications(client, alpha.tenantId, alpha.otherUserId, 40);

    assert.equal(await countFor(client, alpha.tenantId, alpha.ownerId), 130);

    const pruned = await client.query<{ removed: number }>(
      'SELECT prune_notifications_075($1, $2, 100) AS removed',
      [alpha.tenantId, alpha.ownerId]
    );
    assert.equal(pruned.rows[0]?.removed, 30);
    assert.equal(await countFor(client, alpha.tenantId, alpha.ownerId), 100);

    // La bandeja del compañero no se toca: la poda es por destinatario.
    assert.equal(await countFor(client, alpha.tenantId, alpha.otherUserId), 40);

    // Se conservan las más recientes, no unas cualesquiera.
    const kept = await client.query<{ title: string }>(
      `SELECT title FROM notifications
       WHERE tenant_id = $1 AND recipient_user_id = $2
       ORDER BY created_at DESC LIMIT 1`,
      [alpha.tenantId, alpha.ownerId]
    );
    assert.equal(kept.rows[0]?.title, 'Aviso 1');
    const oldest = await client.query<{ title: string }>(
      `SELECT title FROM notifications
       WHERE tenant_id = $1 AND recipient_user_id = $2
       ORDER BY created_at ASC LIMIT 1`,
      [alpha.tenantId, alpha.ownerId]
    );
    assert.equal(oldest.rows[0]?.title, 'Aviso 100');

    // Volver a podar cuando ya se cumple el límite no borra nada.
    const again = await client.query<{ removed: number }>(
      'SELECT prune_notifications_075($1, $2, 100) AS removed',
      [alpha.tenantId, alpha.ownerId]
    );
    assert.equal(again.rows[0]?.removed, 0);

    // Otra empresa: su bandeja es suya y la poda no la alcanza.
    const beta = await seedTenant(client, 'b');
    await seedNotifications(client, beta.tenantId, beta.ownerId, 120);
    await context(client, alpha.tenantId);
    const crossTenant = await client.query<{ removed: number }>(
      'SELECT prune_notifications_075($1, $2, 100) AS removed',
      [beta.tenantId, beta.ownerId]
    );
    assert.equal(
      crossTenant.rows[0]?.removed, 0,
      'RLS impide podar la bandeja de otra empresa.'
    );
    await context(client, beta.tenantId);
    assert.equal(await countFor(client, beta.tenantId, beta.ownerId), 120);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
