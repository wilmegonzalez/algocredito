import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { config } from '../src/core/config/environment.js';

/*
 * Vigencia de las entregas push y poda heredada (auditoría 13.4), PostgreSQL
 * real con el rol de prueba (sin SUPERUSER ni BYPASSRLS). Ningún push real:
 * el transporte del worker se inyecta.
 *
 * - PUSH-01: una entrega no terminal vence a los NOTIFICATION_PUSH_TTL_DAYS
 *   de creada (SKIPPED, `DELIVERY_EXPIRED`), sin fingir envío ni intentos;
 *   dentro del plazo sigue recuperable; SENT no cambia; lo reclamado por un
 *   worker no se toca; un fallo transitorio pasado el plazo no se reintenta;
 *   un token inválido termina enseguida; dos workers no envían dos veces.
 * - Tras vencer, su aviso vuelve a la poda ordinaria.
 * - PUSH-02: el mantenimiento resume el atraso (más de 24 h, más antigua,
 *   vencidas) por empresa, en una sola advertencia sin datos personales.
 * - PUSH-03: la función de base `prune_notifications_075`, llamada
 *   directamente, no borra avisos con entregas recuperables (el retiro de
 *   EXECUTE a PUBLIC se prueba en upgrade-150-151.test.sh).
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: vigencia de entregas push, atraso y poda heredada', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const worker = await import('../src/modules/notifications/notification-worker.service.js') as Record<string, any>;
  const retention = await import('../src/core/database/retention.service.js') as Record<string, any>;
  const { encryptPushToken } = await import('../src/modules/notifications/push-token.crypto.js');
  const { InAppNotificationChannel } = await import('../src/modules/notifications/notification-channel.js');

  const originalKey = config.PUSH_TOKEN_ENCRYPTION_KEY;
  (config as any).PUSH_TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('base64url');
  let f!: CashFixture;
  let other!: CashFixture;
  const devices: Record<string, string> = {};
  const marker = `PX${randomUUID().slice(0, 6)}`;

  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Vigencia push' });
    other = await seedCashTenant(setup, { label: 'Vigencia push otra' });
    for (const tenant of [f, other]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant.tenantId]);
      const membership = (await setup.query(`SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
        [tenant.tenantId, tenant.officerId])).rows[0].id;
      const session = randomUUID();
      await setup.query(
        `INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
           refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce,client_type)
         VALUES ($1,$2,$3,$4,1,CURRENT_TIMESTAMP + interval '8 hours',repeat('a',64),'{}'::jsonb,$5,repeat('b',64),
           CURRENT_TIMESTAMP + interval '8 hours','n','mobile')`,
        [session, tenant.tenantId, membership, tenant.officerId, randomUUID()]);
      devices[tenant.tenantId] = (await setup.query(
        `INSERT INTO mobile_push_devices (tenant_id,user_id,auth_session_id,platform,token_hash,token_ciphertext)
         VALUES ($1,$2,$3,'ANDROID',$4,$5) RETURNING id`,
        [tenant.tenantId, tenant.officerId, session, randomBytes(32).toString('hex'),
          encryptPushToken(`token-secreto-${tenant.tenantId}`)])).rows[0].id;
    }
  } finally {
    setup.release();
  }

  t.after(async () => {
    (config as any).PUSH_TOKEN_ENCRYPTION_KEY = originalKey;
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const q = (tenant: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(tenant.tenantId, (c) => c.query(sql, params));
  const clean = async (tenant: CashFixture) => {
    await q(tenant, `DELETE FROM notification_push_deliveries WHERE tenant_id = $1`, [tenant.tenantId]);
    await q(tenant, `DELETE FROM notifications WHERE tenant_id = $1`, [tenant.tenantId]);
    await q(tenant, `DELETE FROM notification_outbox WHERE tenant_id = $1`, [tenant.tenantId]);
  };
  /** Aviso con su evento; `minutes`/`ageDays` ordenan la bandeja. */
  const notice = async (tenant: CashFixture, options: { ageDays?: number; minutes?: number; title?: string } = {}) => {
    const outboxId = (await q(tenant,
      `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
         status, attempts, processed_at)
       VALUES ($1,'OPERATIONAL_ALERT','push-ttl','Aviso','x',$2,'PROCESSED',1,CURRENT_TIMESTAMP) RETURNING id`,
      [tenant.tenantId, `${marker}-${randomUUID()}`])).rows[0].id;
    return (await q(tenant,
      `INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body, created_at)
       VALUES ($1,$2,$3,'OPERATIONAL_ALERT',$4,'Texto privado del aviso',
         CURRENT_TIMESTAMP - make_interval(days => $5, mins => $6)) RETURNING id`,
      [tenant.tenantId, tenant.officerId, outboxId, options.title ?? `Préstamo ${marker}`,
        options.ageDays ?? 0, options.minutes ?? 0])).rows[0].id as string;
  };
  const push = async (tenant: CashFixture, notificationId: string, status: string, attempts: number,
    age: string, extra: { sentAt?: boolean } = {}) => (await q(tenant,
    `INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts,
       sent_at, created_at, updated_at, available_at)
     VALUES ($1,$2,$3,$4::text,$5, CASE WHEN $6 THEN CURRENT_TIMESTAMP - $7::interval END,
       CURRENT_TIMESTAMP - $7::interval, CURRENT_TIMESTAMP - $7::interval, CURRENT_TIMESTAMP - $7::interval)
     RETURNING id`,
    [tenant.tenantId, notificationId, devices[tenant.tenantId], status, attempts, extra.sentAt === true, age])).rows[0].id as string;
  const delivery = async (tenant: CashFixture, id: string) => (await q(tenant,
    `SELECT status, attempts, last_error AS "lastError", sent_at AS "sentAt" FROM notification_push_deliveries WHERE id = $1`,
    [id])).rows[0];
  type Send = { token: string; notificationId: string };
  const transport = (result: (input: Send) => Promise<any>, sent: Send[] = []) => ({
    enabled: true,
    send: async (input: Send) => { sent.push(input); return result(input); }
  });
  const disabled = { enabled: false, send: async () => { throw new Error('no debe enviarse'); } };

  // ---------------------------------------------------------------- X1
  await t.test('X1. dentro del plazo sigue recuperable; vencida termina SKIPPED sin fingir envío', async () => {
    assert.equal(typeof worker.processPushDeliveries, 'function');
    assert.equal(config.NOTIFICATION_PUSH_TTL_DAYS, 7, 'vigencia por defecto de 7 días');
    await clean(f);
    const recent = await push(f, await notice(f), 'PENDING', 0, '2 days');
    const retryRecent = await push(f, await notice(f), 'FAILED', 3, '2 days');
    const old = await push(f, await notice(f), 'PENDING', 0, '8 days');
    const retryOld = await push(f, await notice(f), 'FAILED', 3, '8 days');
    const sentOld = await push(f, await notice(f), 'SENT', 1, '30 days', { sentAt: true });
    const terminalOld = await push(f, await notice(f), 'FAILED', 8, '30 days');
    // Sin FCM configurado el worker no envía, pero la vigencia se aplica igual.
    await worker.processPushDeliveries(disabled);
    for (const id of [recent, retryRecent]) {
      assert.ok(['PENDING', 'FAILED'].includes((await delivery(f, id)).status), 'recuperable dentro del plazo');
    }
    for (const [id, attempts] of [[old, 0], [retryOld, 3]] as const) {
      const row = await delivery(f, id);
      assert.deepEqual({ status: row.status, lastError: row.lastError, attempts: row.attempts, sentAt: row.sentAt },
        { status: 'SKIPPED', lastError: 'DELIVERY_EXPIRED', attempts, sentAt: null }, 'vencida, sin intentos ni envío falsos');
    }
    assert.equal((await delivery(f, sentOld)).status, 'SENT', 'una enviada no se vuelve vencida');
    assert.deepEqual(await delivery(f, terminalOld).then((row: any) => [row.status, row.attempts]), ['FAILED', 8]);
    await worker.processPushDeliveries(disabled);
    assert.equal((await delivery(f, old)).status, 'SKIPPED', 'una terminal no vuelve a recuperable');
  });

  // ---------------------------------------------------------------- X2
  await t.test('X2. el worker: reclamo en curso intacto, fallo transitorio vencido no se reintenta, token inválido termina', async () => {
    await clean(f);
    // Reclamada por otro worker (bloqueada y PROCESSING): la vigencia no la toca.
    const claimed = await push(f, await notice(f), 'PROCESSING', 1, '8 days');
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
      await holder.query(`UPDATE notification_push_deliveries SET processing_started_at = CURRENT_TIMESTAMP WHERE id = $1`, [claimed]);
      const started = Date.now();
      await worker.processPushDeliveries(disabled);
      assert.ok(Date.now() - started < 10_000, 'no espera al otro worker');
      await holder.query(`UPDATE notification_push_deliveries SET status='SENT', sent_at=CURRENT_TIMESTAMP,
        processing_started_at=NULL WHERE id = $1`, [claimed]);
      await holder.query('COMMIT');
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      holder.release();
    }
    assert.equal((await delivery(f, claimed)).status, 'SENT', 'el resultado del worker prevalece');
    // A punto de vencer: el envío falla de forma transitoria y ya venció.
    const edge = await push(f, await notice(f), 'PENDING', 0, '6 days 23 hours 59 minutes 58 seconds');
    await worker.processPushDeliveries(transport(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return { sent: false, permanent: false, error: 'UNAVAILABLE' };
    }));
    assert.deepEqual(await delivery(f, edge).then((row: any) => [row.status, row.lastError, row.attempts]),
      ['SKIPPED', 'DELIVERY_EXPIRED', 1], 'no se programa otro intento pasado el plazo');
    // Dentro del plazo, un fallo transitorio se reintenta como siempre.
    const transient = await push(f, await notice(f), 'PENDING', 0, '1 hour');
    await worker.processPushDeliveries(transport(async () => ({ sent: false, permanent: false, error: 'UNAVAILABLE' })));
    assert.deepEqual(await delivery(f, transient).then((row: any) => [row.status, row.attempts]), ['FAILED', 1]);
    // Token inválido: termina enseguida y el dispositivo se desactiva.
    await q(f, `DELETE FROM notification_push_deliveries WHERE tenant_id = $1`, [f.tenantId]);
    const invalid = await push(f, await notice(f), 'PENDING', 0, '1 hour');
    await worker.processPushDeliveries(transport(async () => ({ sent: false, permanent: true, error: 'UNREGISTERED' })));
    assert.deepEqual(await delivery(f, invalid).then((row: any) => [row.status, row.lastError]), ['SKIPPED', 'UNREGISTERED']);
    assert.equal((await q(f, `SELECT is_active FROM mobile_push_devices WHERE id=$1`, [devices[f.tenantId]])).rows[0].is_active, false);
    await q(f, `UPDATE mobile_push_devices SET is_active = true WHERE id = $1`, [devices[f.tenantId]]);
  });

  // ---------------------------------------------------------------- X3
  await t.test('X3. dos workers no envían dos veces', async () => {
    await clean(f);
    const ids = [];
    for (let index = 0; index < 5; index += 1) ids.push(await push(f, await notice(f), 'PENDING', 0, '1 hour'));
    const sent: Send[] = [];
    const ok = transport(async () => ({ sent: true, providerMessageId: 'msg' }), sent);
    await Promise.all([worker.processPushDeliveries(ok), worker.processPushDeliveries(ok)]);
    assert.equal(sent.length, 5, 'cada entrega una sola vez');
    for (const id of ids) assert.equal((await delivery(f, id)).status, 'SENT');
  });

  // ---------------------------------------------------------------- X4
  await t.test('X4. un aviso con su push vencido vuelve a la poda ordinaria', async () => {
    await clean(f);
    for (let index = 0; index < 100; index += 1) await notice(f, { minutes: index + 1 });
    const stale = await notice(f, { ageDays: 9, title: 'viejo' });
    const pending = await notice(f, { ageDays: 9, title: 'vigente' });
    await push(f, stale, 'PENDING', 0, '8 days');
    await push(f, pending, 'PENDING', 0, '2 days');
    const deliver = (outboxId: string) => withTenant(f.tenantId, (c) => new InAppNotificationChannel().deliver(c as any, {
      id: outboxId, tenant_id: f.tenantId, event_type: 'OPERATIONAL_ALERT', actor_user_id: null, affected_user_id: null,
      assigned_user_id: null, title: 'Nuevo', body: 'x', resource_type: null, resource_id: null, action_url: null, metadata: {}
    }, [{ type: 'USER', userId: f.officerId }]));
    const event = async () => (await q(f, `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body,
      deduplication_key) VALUES ($1,'OPERATIONAL_ALERT','push-ttl','N','x',$2) RETURNING id`, [f.tenantId, `${marker}-${randomUUID()}`])).rows[0].id;
    await deliver(await event());
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM notifications WHERE id = ANY($1::uuid[])`, [[stale, pending]])).rows[0].n, 2,
      'antes de vencer, ambos protegidos');
    await worker.processPushDeliveries(disabled);
    await deliver(await event());
    const left = (await q(f, `SELECT id FROM notifications WHERE id = ANY($1::uuid[])`, [[stale, pending]])).rows.map((row: any) => row.id);
    assert.deepEqual(left, [pending], 'el vencido se poda; el vigente sigue protegido');
  });

  // ---------------------------------------------------------------- X5
  await t.test('X5. atraso: resumen por empresa, una sola advertencia, sin datos personales ni avisos nuevos', async () => {
    await clean(f);
    await clean(other);
    for (let index = 0; index < 30; index += 1) await push(f, await notice(f), 'PENDING', 0, '30 hours');
    await push(f, await notice(f), 'FAILED', 2, '50 hours');
    await push(f, await notice(f), 'PENDING', 0, '1 hour');
    await push(f, await notice(f), 'SENT', 1, '40 hours', { sentAt: true });
    await push(f, await notice(f), 'SKIPPED', 0, '9 days');
    await q(f, `UPDATE notification_push_deliveries SET last_error = 'DELIVERY_EXPIRED' WHERE tenant_id=$1 AND status='SKIPPED'`, [f.tenantId]);
    await push(other, await notice(other), 'PENDING', 0, '3 days');
    const outboxBefore = (await pool.query(`SELECT count(*)::int AS n FROM notification_outbox`)).rows[0].n;
    const warnings: string[] = [];
    const logs: string[] = [];
    const originalWarn = console.warn;
    const originalLog = console.log;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(' ')); };
    console.log = (...args: unknown[]) => { logs.push(args.join(' ')); };
    let summary: any;
    try {
      summary = await retention.purgeExpiredNotificationDeliveries({ dryRun: true, tenantIds: [f.tenantId, other.tenantId] });
      await retention.runNotificationRetention();
    } finally {
      console.warn = originalWarn;
      console.log = originalLog;
    }
    const backlog = summary.byTenant[f.tenantId].pushBacklog;
    assert.deepEqual({ ...backlog, oldestPendingHours: backlog.oldestPendingHours >= 50 }, {
      pending: 32, processing: 0, retryable: 1, staleOver24h: 31, oldestPendingHours: true, expired: 1, failedTerminal: 0
    });
    assert.equal(summary.byTenant[other.tenantId].pushBacklog.staleOver24h, 1, 'cada empresa con lo suyo');
    assert.equal(summary.pushBacklog.staleOver24h, 32);
    const stale = warnings.filter((line) => /más de 24 h/.test(line));
    assert.equal(stale.length, 1, `una sola advertencia agregada: ${JSON.stringify(warnings)}`);
    const text = [...warnings, ...logs].join('\n');
    for (const secret of [marker, 'Texto privado', 'token-secreto', f.officerId]) {
      assert.equal(text.includes(secret), false, `el registro no lleva ${secret}`);
    }
    const outboxAfter = (await pool.query(`SELECT count(*)::int AS n FROM notification_outbox`)).rows[0].n;
    assert.equal(outboxAfter, outboxBefore, 'la advertencia no crea avisos (sin recursión)');
  });

  // ---------------------------------------------------------------- X6
  await t.test('X6. la función de base heredada no borra avisos con push recuperable', async () => {
    await clean(f);
    for (let index = 0; index < 3; index += 1) await notice(f, { minutes: index + 1 });
    const protectedNotice = await notice(f, { ageDays: 2 });
    const terminalNotice = await notice(f, { ageDays: 3 });
    const pendingPush = await push(f, protectedNotice, 'PENDING', 0, '1 hour');
    await push(f, terminalNotice, 'SENT', 1, '1 hour', { sentAt: true });
    const removed = (await q(f, `SELECT prune_notifications_075($1, $2, 3) AS removed`, [f.tenantId, f.officerId])).rows[0].removed;
    assert.equal(removed, 1, 'devuelve lo que de verdad borró');
    assert.ok(await q(f, `SELECT 1 FROM notification_push_deliveries WHERE id = $1`, [pendingPush]).then((r) => r.rowCount === 1),
      'la entrega pendiente sobrevive');
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM notifications WHERE id = $1`, [terminalNotice])).rows[0].n, 0);
    const fn = (await pool.query(
      `SELECT prosecdef, proacl::text AS acl, proconfig FROM pg_proc
        WHERE oid = 'public.prune_notifications_075(uuid,uuid,integer)'::regprocedure`)).rows[0];
    assert.equal(fn.prosecdef, false, 'SECURITY INVOKER: la RLS se aplica');
    // El runner restaura el baseline sin privilegios (--no-privileges), como
    // la instalación oficial; el REVOKE a PUBLIC lo reaplica
    // runtime-privileges.sql y lo comprueba upgrade-150-151.test.sh con el
    // rol runtime real. Aquí solo se descarta que alguien lo haya concedido.
    assert.ok(!fn.acl || !/(^|[{,])=X/.test(fn.acl), `PUBLIC sin EXECUTE explícito: ${fn.acl}`);
    assert.ok((fn.proconfig ?? []).some((item: string) => item.startsWith('search_path=')), 'search_path fijo');
    // Otra empresa no ve ni poda lo ajeno.
    const theirs = await notice(other, { ageDays: 5 });
    const ownCount = (await q(f, `SELECT prune_notifications_075($1, $2, 0) AS removed`, [other.tenantId, other.officerId])).rows[0].removed;
    assert.equal(ownCount, 0, 'con el contexto de A no se poda la bandeja de B');
    assert.equal((await q(other, `SELECT count(*)::int AS n FROM notifications WHERE id = $1`, [theirs])).rows[0].n, 1);
  });
});
