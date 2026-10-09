import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Desacoplamiento del outbox y seguridad de las entregas push (auditoría
 * 13.3), PostgreSQL real con el rol de prueba (sin SUPERUSER ni BYPASSRLS).
 *
 * RET-01: un evento procesado y vencido que la bandeja todavía referencia se
 * puede purgar; el aviso se conserva con `outbox_id` nulo y sigue
 * listándose, marcándose como leído y aplicando permisos del recurso.
 * RET-02: la poda de la bandeja (100 avisos por persona) no borra un aviso
 * cuya entrega push sigue pendiente, en proceso o con reintentos; las
 * entregas terminales sí se podan. Bajo y alto volumen, concurrencia con el
 * worker, rollback, deduplicación y aislamiento por empresa.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Outcome = { status: number; body: any };

function call(handler: RequestHandler, req: Request): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(value: number) { status = value; return res; },
      json(body: unknown) { resolve({ status, body }); return res; },
      send(body: unknown) { resolve({ status, body }); return res; },
      setHeader() { return res; }
    } as unknown as Response;
    void Promise.resolve(handler(req, res, (error?: any) => (error
      ? (typeof error?.status === 'number' ? resolve({ status: error.status, body: error }) : reject(error))
      : resolve({ status, body: undefined }))));
  });
}

test('PostgreSQL: desacoplamiento del outbox y entregas push protegidas en la poda', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const retention = await import('../src/core/database/retention.service.js') as Record<string, any>;
  const notifications = await import('../src/modules/notifications/notifications.service.js');
  const { InAppNotificationChannel } = await import('../src/modules/notifications/notification-channel.js');

  let f!: CashFixture;
  let other!: CashFixture;
  let loanId = '';
  let device = '';
  const marker = `RD${randomUUID().slice(0, 6)}`;

  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Desacople avisos' });
    other = await seedCashTenant(setup, { label: 'Desacople avisos otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `UPDATE roles SET permissions = permissions || ARRAY['notifications.view','loans.view','clients.view','payments.view','portfolio.assigned']::text[]
        WHERE tenant_id = $1 AND id = (SELECT role_id FROM memberships WHERE tenant_id = $1 AND user_id = $2)`,
      [f.tenantId, f.officerId]);
    await insertAssignment(setup, { tenantId: f.tenantId, officerUserId: f.officerId, reason: 'Fixture de cartera',
      effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    const clientId = randomUUID();
    loanId = randomUUID();
    await setup.query(
      `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
         created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,'Cliente','Desacople','8095550199','ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,$5,$6,'{}'::jsonb,$7,$7)`,
      [clientId, f.tenantId, `CLI-${clientId.slice(0, 8)}`, f.ownerId, f.officerId, f.policyVersionId, f.branchId]);
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
         created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',300,0,1,'MONTHLY',CURRENT_DATE,0,300,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
      [loanId, f.tenantId, clientId, `${marker}-L`, f.ownerId, f.officerId, f.policyVersionId, f.branchId]);
    const membership = (await setup.query(`SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [f.tenantId, f.officerId])).rows[0].id;
    const session = randomUUID();
    await setup.query(
      `INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
         refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce,client_type)
       VALUES ($1,$2,$3,$4,1,CURRENT_TIMESTAMP + interval '8 hours',repeat('a',64),'{}'::jsonb,$5,repeat('b',64),
         CURRENT_TIMESTAMP + interval '8 hours','n','mobile')`,
      [session, f.tenantId, membership, f.officerId, randomUUID()]);
    device = (await setup.query(
      `INSERT INTO mobile_push_devices (tenant_id,user_id,auth_session_id,platform,token_hash,token_ciphertext)
       VALUES ($1,$2,$3,'ANDROID',repeat('d',64),'cifrado') RETURNING id`,
      [f.tenantId, f.officerId, session])).rows[0].id;
  } finally {
    setup.release();
  }

  t.after(async () => {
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
  /** Evento del outbox con su edad; `minutes` permite ordenar avisos recientes. */
  const event = async (tenant: CashFixture, options: { status?: string; attempts?: number; ageDays?: number;
    eventType?: string; dedupKey?: string; minutes?: number } = {}) => (await q(tenant,
    `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
       status, attempts, processed_at, created_at, available_at)
     VALUES ($1,$2,'retention','Aviso','x',$3,$4::text,$5,
       CASE WHEN $4::text = 'PROCESSED' THEN CURRENT_TIMESTAMP - make_interval(days => $6, mins => $7) END,
       CURRENT_TIMESTAMP - make_interval(days => $6, mins => $7), CURRENT_TIMESTAMP - make_interval(days => $6, mins => $7))
     RETURNING id`,
    [tenant.tenantId, options.eventType ?? 'OPERATIONAL_ALERT', options.dedupKey ?? `${marker}-${randomUUID()}`,
      options.status ?? 'PROCESSED', options.attempts ?? 1, options.ageDays ?? 0, options.minutes ?? 0])).rows[0].id as string;
  /** Aviso en la bandeja de `recipient`, con su propio evento. */
  const notice = async (tenant: CashFixture, recipient: string, options: { ageDays?: number; minutes?: number;
    resourceType?: string | null; resourceId?: string | null; title?: string } & Parameters<typeof event>[1] = {}) => {
    const outboxId = await event(tenant, options);
    const id = (await q(tenant,
      `INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body,
         resource_type, resource_id, created_at)
       VALUES ($1,$2,$3,'OPERATIONAL_ALERT',$4,'Texto del aviso',$5,$6,
         CURRENT_TIMESTAMP - make_interval(days => $7, mins => $8))
       RETURNING id`,
      [tenant.tenantId, recipient, outboxId, options.title ?? 'Aviso histórico', options.resourceType ?? null,
        options.resourceId ?? null, options.ageDays ?? 0, options.minutes ?? 0])).rows[0].id as string;
    return { outboxId, id };
  };
  const push = async (notificationId: string, status: string, attempts: number) => (await q(f,
    `INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts, sent_at)
     VALUES ($1,$2,$3,$4::text,$5, CASE WHEN $4::text = 'SENT' THEN CURRENT_TIMESTAMP END) RETURNING id`,
    [f.tenantId, notificationId, device, status, attempts])).rows[0].id as string;
  const exists = async (tenant: CashFixture, table: string, id: string) => (await q(tenant,
    `SELECT 1 FROM ${table} WHERE tenant_id = $1 AND id = $2`, [tenant.tenantId, id])).rowCount === 1;
  const run = (options: Record<string, unknown>) =>
    retention.purgeExpiredNotificationDeliveries({ tenantIds: [f.tenantId], ...options });
  const as = (userId: string, permissions: string[], query: Record<string, unknown> = {}) => ({
    auth: {
      tenantId: f.tenantId, userId, role: 'CUSTOM', roleCode: 'CUSTOM', permissions, clientType: 'web'
    },
    branchContext: f.branchContext, params: {}, query, body: {}, get: () => undefined
  }) as unknown as Request;
  const officerPermissions = ['notifications.view', 'loans.view', 'clients.view', 'payments.view', 'portfolio.assigned'];
  /** Entrega un aviso nuevo al gestor con el canal real: inserta y poda su bandeja. */
  const deliverNew = (client: Awaited<ReturnType<typeof pool.connect>>, outboxId: string) =>
    new InAppNotificationChannel().deliver(client as any, {
      id: outboxId, tenant_id: f.tenantId, event_type: 'OPERATIONAL_ALERT', actor_user_id: null,
      affected_user_id: null, assigned_user_id: null, title: 'Aviso nuevo', body: 'x', resource_type: null,
      resource_id: null, action_url: null, metadata: {}
    }, [{ type: 'USER', userId: f.officerId }]);

  // ---------------------------------------------------------------- E0
  await t.test('E0. la FK de la bandeja al outbox admite nulo y se desacopla al borrar (SET NULL)', async () => {
    const fk = (await pool.query(
      `SELECT constraint_.confdeltype AS "onDelete", constraint_.condeferrable AS deferrable,
              attribute.attnotnull AS "notNull"
         FROM pg_constraint constraint_
         JOIN pg_attribute attribute ON attribute.attrelid = constraint_.conrelid
          AND attribute.attnum = constraint_.conkey[1]
        WHERE constraint_.conrelid = 'public.notifications'::regclass
          AND constraint_.confrelid = 'public.notification_outbox'::regclass`)).rows;
    assert.deepEqual(fk, [{ onDelete: 'n', deferrable: false, notNull: false }],
      'ON DELETE SET NULL, no diferible, columna nulable');
    const push = (await pool.query(
      `SELECT confdeltype AS "onDelete" FROM pg_constraint
        WHERE conrelid = 'public.notification_push_deliveries'::regclass
          AND confrelid = 'public.notifications'::regclass`)).rows;
    assert.deepEqual(push, [{ onDelete: 'c' }], 'la relación de push no cambia');
    const unique = (await pool.query(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'public.notifications'::regclass AND contype = 'u'`)).rows.map((row: any) => row.def);
    assert.deepEqual(unique, ['UNIQUE (outbox_id, recipient_user_id)'], 'la unicidad por evento y destinatario sigue');
    const rls = (await pool.query(`SELECT relrowsecurity AND relforcerowsecurity AS forced FROM pg_class
      WHERE oid = 'public.notifications'::regclass`)).rows[0].forced;
    assert.equal(rls, true);
  });

  // ---------------------------------------------------------------- E1
  await t.test('E1. RET-01 bajo volumen: los eventos vencidos se purgan y los avisos siguen, sin evento', async () => {
    await clean(f);
    const items: Array<{ outboxId: string; id: string; age: number }> = [];
    for (let index = 0; index < 20; index += 1) {
      const age = index * 19;
      items.push({ ...(await notice(f, f.officerId, { ageDays: age, title: `Aviso ${index}` })), age });
    }
    const loanNotice = await notice(f, f.officerId, { ageDays: 150, resourceType: 'loan', resourceId: loanId,
      title: `Préstamo ${marker}` });
    const expired = items.filter((item) => item.age > 90).length + 1;
    const dry = await run({ dryRun: true });
    const counts = dry.byTenant[f.tenantId].outbox;
    assert.equal(counts.blockedByReference, 0, `la referencia ya no bloquea: ${JSON.stringify(counts)}`);
    assert.equal(counts.deleteEligible, expired);
    assert.equal(counts.referencedByInbox, expired, 'eliminables con aviso vinculado');
    assert.equal(dry.byTenant[f.tenantId].inboxLinksToDetach, expired, 'avisos que quedarían sin evento');
    const real = await run({ dryRun: false });
    assert.equal(real.byTenant[f.tenantId].outbox.deleted, expired, 'borra lo que simuló');
    assert.equal(real.byTenant[f.tenantId].errors, 0);
    for (const item of [...items, { ...loanNotice, age: 150 }]) {
      assert.ok(await exists(f, 'notifications', item.id), 'el aviso se conserva');
      assert.equal(await exists(f, 'notification_outbox', item.outboxId), item.age <= 90, 'el evento sigue solo si no venció');
    }
    const detached = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND outbox_id IS NULL`,
      [f.tenantId])).rows[0].n;
    assert.equal(detached, expired, 'los avisos quedan con outbox_id nulo');
    // Bandeja: listado, contenido, permisos del recurso y lectura siguen sin el evento.
    const inbox = await withBranch(f, () => call(notifications.getNotifications,
      as(f.officerId, officerPermissions, { limit: '50' })));
    assert.equal(inbox.status, 200);
    assert.equal(inbox.body.pagination.total, 21);
    const listed = (inbox.body.items as any[]).find((entry) => entry.id === loanNotice.id);
    assert.equal(listed.title, `Préstamo ${marker}`, 'título conservado');
    assert.equal(listed.resourceId, loanId, 'el gestor conserva acceso al recurso');
    const outsider = await withBranch(f, () => call(notifications.getNotifications,
      as(f.officerId, ['notifications.view'], { limit: '50' })));
    assert.equal((outsider.body.items as any[]).find((entry) => entry.id === loanNotice.id).restricted, true,
      'sin evento, el acceso al recurso sigue decidiendo: nulo no concede nada');
    const read = await withBranch(f, () => call(notifications.postMarkAllRead, as(f.officerId, officerPermissions)));
    assert.ok(read.status < 300);
    const unread = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND read_at IS NULL`,
      [f.tenantId])).rows[0].n;
    assert.equal(unread, 0, 'se marcan como leídos aunque no tengan evento');
  });

  // ---------------------------------------------------------------- E2
  await t.test('E2. siguen protegidos: pendientes, en proceso, reintentables, recientes y recordatorios', async () => {
    await clean(f);
    const inWindow = (await q(f, `SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date - 30, 'YYYY-MM-DD') AS d
      FROM organizations WHERE id = $1`, [f.tenantId])).rows[0].d;
    const kept = [
      await notice(f, f.officerId, { status: 'PENDING', attempts: 0, ageDays: 400 }),
      await notice(f, f.officerId, { status: 'PROCESSING', attempts: 1, ageDays: 400 }),
      await notice(f, f.officerId, { status: 'FAILED', attempts: 3, ageDays: 400 }),
      await notice(f, f.officerId, { ageDays: 30 }),
      await notice(f, f.officerId, { ageDays: 100, eventType: 'PAYMENT_PROMISE_DUE',
        dedupKey: `payment-promise-due:${randomUUID()}:${inWindow}` })
    ];
    const real = await run({ dryRun: false });
    assert.equal(real.byTenant[f.tenantId].outbox.deleted, 0);
    assert.equal(real.byTenant[f.tenantId].outbox.protectedByDeduplication, 1, 'el recordatorio vinculado sigue protegido');
    for (const item of kept) assert.ok(await exists(f, 'notification_outbox', item.outboxId));
  });

  // ---------------------------------------------------------------- E3
  await t.test('E3. RET-02: la poda conserva avisos con entregas push pendientes, en proceso o reintentables', async () => {
    await clean(f);
    // 100 avisos recientes y, más antiguos, uno por cada estado de entrega.
    for (let index = 0; index < 100; index += 1) await notice(f, f.officerId, { minutes: index + 1 });
    const old = async (label: string) => notice(f, f.officerId, { ageDays: 10, title: label });
    const pending = await old('pendiente');
    const processing = await old('en proceso');
    const retry = await old('reintento');
    const sent = await old('enviado');
    const skipped = await old('omitido');
    const failedTerminal = await old('fallo definitivo');
    const noPush = await old('sin push');
    const deliveries = {
      pending: await push(pending.id, 'PENDING', 0),
      processing: await push(processing.id, 'PROCESSING', 1),
      retry: await push(retry.id, 'FAILED', 3),
      sent: await push(sent.id, 'SENT', 1),
      skipped: await push(skipped.id, 'SKIPPED', 1),
      failedTerminal: await push(failedTerminal.id, 'FAILED', 8)
    };
    const fresh = await event(f, {});
    await withTenant(f.tenantId, (c) => deliverNew(c, fresh));
    for (const item of [pending, processing, retry]) assert.ok(await exists(f, 'notifications', item.id), 'aviso protegido');
    for (const key of ['pending', 'processing', 'retry'] as const) {
      assert.ok(await exists(f, 'notification_push_deliveries', deliveries[key]), `la entrega ${key} sigue`);
    }
    for (const item of [sent, skipped, failedTerminal, noPush]) {
      assert.equal(await exists(f, 'notifications', item.id), false, 'lo terminal o sin push se poda');
    }
    const total = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND recipient_user_id=$2`,
      [f.tenantId, f.officerId])).rows[0].n;
    assert.equal(total, 103, '100 recientes y 3 protegidos por encima del límite, a la vista');
    const summary = await run({ dryRun: true });
    assert.equal(summary.byTenant[f.tenantId].inboxOverLimit, 3, 'el desborde se informa');
    // Al terminar la entrega, la siguiente poda lo libera.
    await q(f, `UPDATE notification_push_deliveries SET status='SENT', sent_at=CURRENT_TIMESTAMP WHERE id = $1`,
      [deliveries.pending]);
    await withTenant(f.tenantId, async (c) => deliverNew(c, await event(f, {})));
    assert.equal(await exists(f, 'notifications', pending.id), false, 'terminal: entra en la poda ordinaria');
    assert.ok(await exists(f, 'notifications', processing.id));
  });

  // ---------------------------------------------------------------- E4
  await t.test('E4. concurrencia: el worker con la entrega reclamada, rollback de la poda y otra empresa', async () => {
    await clean(f);
    for (let index = 0; index < 100; index += 1) await notice(f, f.officerId, { minutes: index + 1 });
    const claimed = await notice(f, f.officerId, { ageDays: 5, title: 'reclamado' });
    const delivery = await push(claimed.id, 'PENDING', 0);
    const worker = await pool.connect();
    try {
      // El worker reclama la entrega (FOR UPDATE + PROCESSING) y aún no confirma.
      await worker.query('BEGIN');
      await worker.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
      await worker.query(`SELECT 1 FROM notification_push_deliveries WHERE id = $1 FOR UPDATE`, [delivery]);
      await worker.query(`UPDATE notification_push_deliveries SET status='PROCESSING', attempts=attempts+1,
        processing_started_at=CURRENT_TIMESTAMP WHERE id = $1`, [delivery]);
      const started = Date.now();
      await withTenant(f.tenantId, async (c) => deliverNew(c, await event(f, {})));
      assert.ok(Date.now() - started < 10_000, 'la poda no espera al worker');
      await worker.query(`UPDATE notification_push_deliveries SET status='SENT', sent_at=CURRENT_TIMESTAMP,
        processing_started_at=NULL WHERE id = $1`, [delivery]);
      await worker.query('COMMIT');
    } finally {
      await worker.query('ROLLBACK').catch(() => undefined);
      worker.release();
    }
    assert.ok(await exists(f, 'notification_push_deliveries', delivery), 'la entrega no desapareció bajo el worker');
    assert.equal((await q(f, `SELECT status FROM notification_push_deliveries WHERE id=$1`, [delivery])).rows[0].status, 'SENT');
    // Rollback: una entrega que falla deshace también su poda.
    const terminal = await notice(f, f.officerId, { ageDays: 6, title: 'terminal' });
    await push(terminal.id, 'SENT', 1);
    await assert.rejects(withTenant(f.tenantId, async (c) => {
      await deliverNew(c, await event(f, {}));
      throw new Error('fallo simulado después de podar');
    }));
    assert.ok(await exists(f, 'notifications', terminal.id), 'el rollback conserva lo que se iba a podar');
    // Otra empresa: su bandeja y su evento vencido no se tocan.
    const theirs = await notice(other, other.officerId, { ageDays: 150 });
    await run({ dryRun: false });
    assert.ok(await exists(other, 'notification_outbox', theirs.outboxId), 'la limpieza de A no toca a B');
    assert.ok(await exists(other, 'notifications', theirs.id));
  });

  // ---------------------------------------------------------------- E5
  await t.test('E5. alto volumen: poda con mezcla de estados y retención que desacopla en lotes', async () => {
    await clean(f);
    // 300 avisos viejos de 120 días: uno de cada cinco con push pendiente.
    await q(f,
      `WITH events AS (
         INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
           status, attempts, processed_at, created_at, available_at)
         SELECT $1, 'OPERATIONAL_ALERT', 'retention', 'R', 'x', $2 || '-bulk-' || n, 'PROCESSED', 1,
                CURRENT_TIMESTAMP - make_interval(days => 120, mins => n), CURRENT_TIMESTAMP - make_interval(days => 120, mins => n),
                CURRENT_TIMESTAMP - make_interval(days => 120, mins => n)
           FROM generate_series(1, 300) n
         RETURNING id, created_at, deduplication_key),
       inbox AS (
         INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body, created_at)
         SELECT $1, $3, id, 'OPERATIONAL_ALERT', 'Aviso', 'x', created_at FROM events
         RETURNING id, created_at)
       INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts)
       SELECT $1, id, $4, CASE WHEN row_number() OVER (ORDER BY created_at) % 5 = 0 THEN 'PENDING' ELSE 'SENT' END, 0
         FROM inbox`,
      [f.tenantId, marker, f.officerId, device]);
    const dry = await run({ dryRun: true });
    assert.equal(dry.byTenant[f.tenantId].outbox.deleteEligible, 300);
    assert.equal(dry.byTenant[f.tenantId].inboxLinksToDetach, 300);
    const real = await run({ dryRun: false });
    assert.equal(real.byTenant[f.tenantId].outbox.deleted, 300, 'la retención es efectiva aunque haya avisos');
    await withTenant(f.tenantId, async (c) => deliverNew(c, await event(f, {})));
    const after = (await q(f,
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM notification_push_deliveries d
                WHERE d.notification_id = n.id AND d.status = 'PENDING'))::int AS pending
         FROM notifications n WHERE n.tenant_id = $1 AND n.recipient_user_id = $2`,
      [f.tenantId, f.officerId])).rows[0];
    const pendingDeliveries = (await q(f, `SELECT count(*)::int AS n FROM notification_push_deliveries
      WHERE tenant_id=$1 AND status='PENDING'`, [f.tenantId])).rows[0].n;
    assert.equal(pendingDeliveries, 60, 'ninguna entrega pendiente se perdió');
    assert.equal(after.pending, 60);
    assert.ok(after.total >= 100 && after.total <= 161, `poda acotada: ${after.total}`);
  });
});
