import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { config } from '../src/core/config/environment.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Integridad de la retención de notificaciones (auditoría 13.2), PostgreSQL
 * real con el rol de prueba (no dueño de BYPASSRLS).
 *
 * - Mapa real de dependencias del outbox, la bandeja y las entregas push.
 * - Usuario de bajo volumen: avisos de un año que siguen en su bandeja. Con
 *   la FK RESTRICT (13.2) retenían sus eventos; desde la 150 (13.3) los
 *   eventos vencidos se purgan y los avisos quedan sin evento.
 * - Clasificación: vencido por edad, por estado, bloqueado por referencia,
 *   protegido por deduplicación, por reintento o en proceso, eliminable y
 *   eliminado. La simulación coincide con lo que el borrado hace y no muta.
 * - Un primer lote bloqueado no impide borrar lo eliminable que hay detrás.
 * - Concurrencia: reclamo del worker, dos limpiezas y referencia tardía; un
 *   error en una empresa no detiene a las demás.
 * - Deduplicación de recordatorios frente a cambios de búsqueda hacia atrás
 *   y de anticipación, reprogramación legítima, reasignación y dos empresas.
 * Ninguna base persistente: el runner usa un clúster desechable.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: integridad y limpieza segura de la retención de notificaciones', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const retention = await import('../src/core/database/retention.service.js') as Record<string, any>;
  const worker = await import('../src/modules/notifications/notification-worker.service.js');

  let f!: CashFixture;
  let other!: CashFixture;
  const marker = `RI${randomUUID().slice(0, 6)}`;
  const original = {
    lookback: config.NOTIFICATION_LOOKBACK_DAYS,
    mode: config.NOTIFICATION_RETENTION_MODE
  };
  const loans: Record<string, { loanId: string; clientId: string }> = {};

  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Retención integridad' });
    other = await seedCashTenant(setup, { label: 'Retención integridad otra' });
    for (const tenant of [f, other]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant.tenantId]);
      for (const officer of [tenant.officerId, tenant.cashierId]) {
        await insertAssignment(setup, { tenantId: tenant.tenantId, officerUserId: officer, reason: 'Fixture de cartera',
          effectiveFrom: null, effectiveUntil: null, assignedBy: tenant.ownerId });
      }
      for (const key of ['A', 'B', 'C']) {
        const clientId = randomUUID();
        const loanId = randomUUID();
        loans[`${tenant.tenantId}:${key}`] = { loanId, clientId };
        await setup.query(
          `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
             created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
           VALUES ($1,$2,$3,'Cliente','Retención','8095550188','ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,$5,$6,'{}'::jsonb,$7,$7)`,
          [clientId, tenant.tenantId, `CLI-${clientId.slice(0, 8)}`, tenant.ownerId, tenant.officerId,
            tenant.policyVersionId, tenant.branchId]);
        // Sin cuotas: solo promesas y seguimientos generan recordatorios aquí.
        await setup.query(
          `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
             installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
             created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
           VALUES ($1,$2,$3,$4,'DOP',300,0,1,'MONTHLY',CURRENT_DATE,0,300,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
          [loanId, tenant.tenantId, clientId, `${marker}-${key}`, tenant.ownerId, tenant.officerId,
            tenant.policyVersionId, tenant.branchId]);
      }
    }
  } finally {
    setup.release();
  }

  t.after(async () => {
    config.NOTIFICATION_LOOKBACK_DAYS = original.lookback;
    config.NOTIFICATION_RETENTION_MODE = original.mode;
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
  const localDate = async (tenant: CashFixture, offsetDays: number): Promise<string> => (await q(tenant,
    `SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date + $2::int, 'YYYY-MM-DD') AS day
       FROM organizations WHERE id = $1`, [tenant.tenantId, offsetDays])).rows[0].day;
  /** Inserta un evento del outbox con su edad, estado e intentos. */
  const outbox = async (tenant: CashFixture, key: string, options: {
    status?: string; attempts?: number; ageDays: number; eventType?: string; dedupKey?: string;
  }) => (await q(tenant,
    `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
       status, attempts, processed_at, created_at, available_at)
     VALUES ($1,$2,'retention','Retención','x',$3,$4::text,$5,
       CASE WHEN $4::text = 'PROCESSED' THEN CURRENT_TIMESTAMP - make_interval(days => $6) END,
       CURRENT_TIMESTAMP - make_interval(days => $6), CURRENT_TIMESTAMP - make_interval(days => $6))
     RETURNING id`,
    [tenant.tenantId, options.eventType ?? 'OPERATIONAL_ALERT', options.dedupKey ?? `${marker}-${key}`,
      options.status ?? 'PROCESSED', options.attempts ?? 1, options.ageDays])).rows[0].id as string;
  /** Un aviso en la bandeja que referencia el evento (FK RESTRICT). */
  const inbox = async (tenant: CashFixture, outboxId: string, recipient: string, ageDays: number) => (await q(tenant,
    `INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body, created_at)
     VALUES ($1,$2,$3,'OPERATIONAL_ALERT','Aviso','x', CURRENT_TIMESTAMP - make_interval(days => $4))
     RETURNING id`, [tenant.tenantId, recipient, outboxId, ageDays])).rows[0].id as string;
  const exists = async (tenant: CashFixture, table: string, id: string) => (await q(tenant,
    `SELECT 1 FROM ${table} WHERE tenant_id = $1 AND id = $2`, [tenant.tenantId, id])).rowCount === 1;
  const run = (options: Record<string, unknown>) =>
    retention.purgeExpiredNotificationDeliveries({ tenantIds: [f.tenantId], ...options });
  const forTenant = (summary: any, tenant: CashFixture) => summary?.byTenant?.[tenant.tenantId];
  const clean = async (tenant: CashFixture) => {
    await q(tenant, `DELETE FROM notifications WHERE tenant_id = $1`, [tenant.tenantId]);
    await q(tenant, `DELETE FROM notification_outbox WHERE tenant_id = $1`, [tenant.tenantId]);
  };

  // ---------------------------------------------------------------- R0
  await t.test('R0. mapa real de dependencias: solo la bandeja referencia al outbox', async () => {
    const fks = (await pool.query(
      `SELECT child.relname AS child, parent.relname AS parent, constraint_.confdeltype AS "onDelete",
              (SELECT bool_and(attribute.attnotnull) FROM pg_attribute attribute
                WHERE attribute.attrelid = constraint_.conrelid AND attribute.attnum = ANY(constraint_.conkey)) AS "notNull"
         FROM pg_constraint constraint_
         JOIN pg_class child ON child.oid = constraint_.conrelid
         JOIN pg_class parent ON parent.oid = constraint_.confrelid
        WHERE constraint_.contype = 'f'
          AND parent.relname IN ('notification_outbox', 'notifications', 'notification_push_deliveries')
        ORDER BY 1, 2`)).rows;
    assert.deepEqual(fks, [
      { child: 'notification_push_deliveries', parent: 'notifications', onDelete: 'c', notNull: true },
      // Desde la 150 (auditoría 13.3) el aviso suelta su evento al purgarlo.
      { child: 'notifications', parent: 'notification_outbox', onDelete: 'n', notNull: false }
    ], 'nada más depende del outbox ni de las entregas push');
    const rls = (await pool.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relname IN ('notification_outbox','notifications','notification_push_deliveries') ORDER BY 1`)).rows;
    assert.ok(rls.every((row: any) => row.relrowsecurity && row.relforcerowsecurity), 'RLS con FORCE');
    const role = (await pool.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows[0];
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false }, 'rol sin SUPERUSER ni BYPASSRLS');
  });

  // ---------------------------------------------------------------- R1
  await t.test('R1. usuario de bajo volumen: 20 avisos en un año; sus eventos vencidos se purgan y los avisos siguen', async () => {
    await clean(f);
    const ids: string[] = [];
    for (let index = 0; index < 20; index += 1) {
      const age = index * 19; // 0, 19, …, 361 días
      const id = await outbox(f, `low-${index}`, { ageDays: age });
      await inbox(f, id, f.officerId, age);
      ids.push(id);
    }
    const expired = Array.from({ length: 20 }, (_, i) => i * 19).filter((age) => age > 90).length;
    const dry = await run({ dryRun: true });
    const counts = forTenant(dry, f)?.outbox;
    assert.ok(counts, `la limpieza informa por empresa y tipo: ${JSON.stringify(dry)}`);
    assert.equal(counts.inspected, 20);
    assert.equal(counts.ageEligible, expired, 'vencidos por edad');
    // 13.2 los informaba bloqueados por la FK RESTRICT; con la 150 (13.3) se
    // purgan y la bandeja los conserva sin evento.
    assert.equal(counts.blockedByReference, 0, 'la bandeja ya no bloquea');
    assert.equal(counts.deleteEligible, expired);
    assert.equal(counts.referencedByInbox, expired, 'todos tienen aviso en la bandeja');
    assert.equal(forTenant(dry, f).oldestBlockedByReferenceDays, null);
    const real = await run({ dryRun: false });
    assert.equal(forTenant(real, f).outbox.deleted, expired);
    assert.equal(forTenant(real, f).errors, 0, 'sin violar la FK');
    const remaining = (await q(f, `SELECT count(*)::int AS n FROM notification_outbox WHERE tenant_id=$1 AND id = ANY($2::uuid[])`,
      [f.tenantId, ids])).rows[0].n;
    assert.equal(remaining, 20 - expired, 'solo siguen los eventos dentro del plazo');
    const kept = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE tenant_id=$1 AND recipient_user_id=$2`,
      [f.tenantId, f.officerId])).rows[0].n;
    assert.equal(kept, 20, 'la bandeja no se toca');
  });

  // ---------------------------------------------------------------- R2
  await t.test('R2. clasificación exacta; la simulación no muta y el borrado hace lo mismo que simuló', async () => {
    await clean(f);
    const inWindow = await localDate(f, -60);
    const outWindow = await localDate(f, -120);
    const id = {
      processedRecent: await outbox(f, 'processed-recent', { ageDays: 30 }),
      processedOld: await outbox(f, 'processed-old', { ageDays: 120 }),
      referencedOld: await outbox(f, 'referenced-old', { ageDays: 150 }),
      failedTerminalOld: await outbox(f, 'failed-terminal-old', { status: 'FAILED', attempts: 8, ageDays: 200 }),
      failedTerminalRecent: await outbox(f, 'failed-terminal-recent', { status: 'FAILED', attempts: 8, ageDays: 120 }),
      failedRetryOld: await outbox(f, 'failed-retry-old', { status: 'FAILED', attempts: 3, ageDays: 400 }),
      pendingOld: await outbox(f, 'pending-old', { status: 'PENDING', attempts: 0, ageDays: 400 }),
      processingOld: await outbox(f, 'processing-old', { status: 'PROCESSING', attempts: 1, ageDays: 400 }),
      reminderInWindow: await outbox(f, 'reminder-in', { ageDays: 100, eventType: 'PAYMENT_PROMISE_DUE',
        dedupKey: `payment-promise-due:${randomUUID()}:${inWindow}` }),
      reminderOutWindow: await outbox(f, 'reminder-out', { ageDays: 125, eventType: 'PAYMENT_PROMISE_DUE',
        dedupKey: `payment-promise-due:${randomUUID()}:${outWindow}` })
    };
    const notificationId = await inbox(f, id.referencedOld, f.officerId, 150);
    const snapshot = async () => (await q(f,
      `SELECT id, status, attempts, available_at, processed_at, last_error FROM notification_outbox
        WHERE tenant_id = $1 ORDER BY id`, [f.tenantId])).rows;
    const auditBefore = (await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    const before = await snapshot();
    const dry = await run({ dryRun: true });
    assert.deepEqual(await snapshot(), before, 'la simulación no cambia estados, intentos ni fechas');
    const counts = forTenant(dry, f)?.outbox;
    assert.ok(counts, JSON.stringify(dry));
    assert.deepEqual({ ...counts }, {
      inspected: 10,
      ageEligible: 8,
      stateEligible: 5, // procesados y fallidos definitivos vencidos, incluidos los recordatorios
      blockedByReference: 0,
      protectedByDeduplication: 1,
      protectedByRetry: 1,
      protectedByProcessing: 2,
      deleteEligible: 4, // incluido el que tiene aviso en la bandeja (150)
      referencedByInbox: 1,
      deleted: 0
    });
    assert.equal(counts.blockedByReference + counts.protectedByDeduplication + counts.protectedByRetry
      + counts.protectedByProcessing + counts.deleteEligible, counts.ageEligible, 'categorías excluyentes');
    const real = await run({ dryRun: false });
    assert.equal(forTenant(real, f).outbox.deleted, counts.deleteEligible, 'borra exactamente lo simulado');
    for (const gone of [id.processedOld, id.referencedOld, id.failedTerminalOld, id.reminderOutWindow]) {
      assert.equal(await exists(f, 'notification_outbox', gone), false);
    }
    for (const kept of [id.processedRecent, id.failedTerminalRecent, id.failedRetryOld,
      id.pendingOld, id.processingOld, id.reminderInWindow]) {
      assert.ok(await exists(f, 'notification_outbox', kept));
    }
    assert.ok(await exists(f, 'notifications', notificationId), 'el aviso de la bandeja sigue');
    assert.equal((await q(f, `SELECT outbox_id FROM notifications WHERE id = $1`, [notificationId])).rows[0].outbox_id,
      null, 'sin evento');
    const auditAfter = (await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    assert.equal(auditAfter, auditBefore, 'la auditoría no cambia');
  });

  // ---------------------------------------------------------------- R3
  await t.test('R3. entregas push: estados terminales y protegidos, en simulación y borrado', async () => {
    await clean(f);
    const session = randomUUID();
    const membership = (await q(f, `SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2`,
      [f.tenantId, f.officerId])).rows[0].id;
    await q(f,
      `INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,public_jwk,
         refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce,client_type)
       VALUES ($1,$2,$3,$4,1,CURRENT_TIMESTAMP + interval '8 hours',repeat('a',64),'{}'::jsonb,$5,repeat('b',64),
         CURRENT_TIMESTAMP + interval '8 hours','n','mobile')`,
      [session, f.tenantId, membership, f.officerId, randomUUID()]);
    const device = (await q(f,
      `INSERT INTO mobile_push_devices (tenant_id,user_id,auth_session_id,platform,token_hash,token_ciphertext)
       VALUES ($1,$2,$3,'ANDROID',repeat('c',64),'cifrado') RETURNING id`,
      [f.tenantId, f.officerId, session])).rows[0].id;
    const parents: string[] = [];
    const push = async (status: string, attempts: number, ageDays: number) => {
      // Cada entrega cuelga de su propio aviso reciente (UNIQUE notification_id, device_id).
      const parent = await outbox(f, `push-parent-${status}`, { ageDays: 10 });
      parents.push(parent);
      const notificationId = await inbox(f, parent, f.officerId, 10);
      return (await q(f,
        `INSERT INTO notification_push_deliveries (tenant_id, notification_id, device_id, status, attempts,
           sent_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4::text,$5, CASE WHEN $4::text = 'SENT' THEN CURRENT_TIMESTAMP - make_interval(days => $6) END,
           CURRENT_TIMESTAMP - make_interval(days => $6), CURRENT_TIMESTAMP - make_interval(days => $6))
         RETURNING id`, [f.tenantId, notificationId, device, status, attempts, ageDays])).rows[0].id as string;
    };
    const sentOld = await push('SENT', 1, 120);
    const skippedOld = await push('SKIPPED', 0, 200);
    const pendingOld = await push('PENDING', 0, 400);
    const dry = await run({ dryRun: true });
    const counts = forTenant(dry, f)?.push;
    assert.ok(counts, JSON.stringify(dry));
    assert.equal(counts.inspected, 3);
    assert.equal(counts.ageEligible, 3);
    assert.equal(counts.protectedByProcessing, 1, 'pendiente: nunca');
    assert.equal(counts.deleteEligible, 2);
    assert.ok(await exists(f, 'notification_push_deliveries', sentOld), 'la simulación no borra');
    const real = await run({ dryRun: false });
    assert.equal(forTenant(real, f).push.deleted, 2);
    assert.equal(await exists(f, 'notification_push_deliveries', sentOld), false);
    assert.equal(await exists(f, 'notification_push_deliveries', skippedOld), false);
    assert.ok(await exists(f, 'notification_push_deliveries', pendingOld));
    const inboxCount = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE outbox_id = ANY($1::uuid[])`,
      [parents])).rows[0].n;
    assert.equal(inboxCount, 3, 'borrar la entrega no borra el aviso');
    await q(f, `DELETE FROM notification_push_deliveries WHERE tenant_id = $1`, [f.tenantId]);
  });

  // ---------------------------------------------------------------- R4
  await t.test('R4. un primer lote protegido no detiene lo eliminable que hay detrás', async () => {
    await clean(f);
    // 520 eventos viejos protegidos (reintentables, más que un lote) y, más
    // recientes que ellos, 5 eliminables. Desde la 150 la bandeja ya no
    // bloquea; el filtro previo al lote es el mismo para lo protegido.
    await q(f,
      `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
         status, attempts, created_at, available_at)
       SELECT $1, 'OPERATIONAL_ALERT', 'retention', 'R', 'x', $2 || '-retry-' || n, 'FAILED', 3,
              CURRENT_TIMESTAMP - make_interval(days => 300), CURRENT_TIMESTAMP - make_interval(days => 300)
         FROM generate_series(1, 520) n`,
      [f.tenantId, marker]);
    const free: string[] = [];
    for (let index = 0; index < 5; index += 1) free.push(await outbox(f, `free-${index}`, { ageDays: 100 }));
    const real = await run({ dryRun: false });
    assert.equal(forTenant(real, f).outbox.protectedByRetry, 520);
    assert.equal(forTenant(real, f).outbox.deleted, 5, 'lo eliminable se borra aunque el lote más viejo esté protegido');
    for (const id of free) assert.equal(await exists(f, 'notification_outbox', id), false);
  });

  // ---------------------------------------------------------------- R5
  await t.test('R5. concurrencia: reclamo del worker, dos limpiezas y referencia tardía', async () => {
    await clean(f);
    const claimed = await outbox(f, 'claimed', { ageDays: 120 });
    const late = await outbox(f, 'late-reference', { ageDays: 120 });
    const free = await outbox(f, 'free', { ageDays: 120 });
    const holder = await pool.connect();
    const referer = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
      await holder.query('SELECT 1 FROM notification_outbox WHERE id = $1 FOR UPDATE', [claimed]);
      // Una referencia que llega mientras corre la limpieza (aún sin COMMIT).
      await referer.query('BEGIN');
      await referer.query(`SELECT set_config('app.tenant_id', $1, true)`, [f.tenantId]);
      await referer.query(
        `INSERT INTO notifications (tenant_id, recipient_user_id, outbox_id, event_type, title, body)
         VALUES ($1,$2,$3,'OPERATIONAL_ALERT','Aviso','x')`, [f.tenantId, f.officerId, late]);
      const started = Date.now();
      const [first, second] = await Promise.all([run({ dryRun: false }), run({ dryRun: false })]);
      assert.ok(Date.now() - started < 15_000, 'no espera a los cerrojos ajenos');
      assert.ok(first.skipped || second.skipped, 'dos limpiezas a la vez: una cede');
      const done = first.skipped ? second : first;
      assert.equal(forTenant(done, f).errors, 0, JSON.stringify(done));
      assert.equal(await exists(f, 'notification_outbox', free), false, 'lo libre se borra');
      await referer.query('COMMIT');
      await holder.query('COMMIT');
    } finally {
      await referer.query('ROLLBACK').catch(() => undefined);
      await holder.query('ROLLBACK').catch(() => undefined);
      referer.release();
      holder.release();
    }
    assert.ok(await exists(f, 'notification_outbox', claimed), 'el evento reclamado por otro no se toca');
    assert.ok(await exists(f, 'notification_outbox', late), 'el que adquirió una referencia se conserva');
    const reference = (await q(f, `SELECT count(*)::int AS n FROM notifications WHERE outbox_id = $1`, [late])).rows[0].n;
    assert.equal(reference, 1, 'la referencia tardía es válida');
  });

  // ---------------------------------------------------------------- R6
  await t.test('R6. deduplicación: búsqueda hacia atrás, anticipación, reprogramación, reasignación y empresas', async () => {
    await clean(f);
    await clean(other);
    const promise = async (tenant: CashFixture, loanKey: string, offset: number) => {
      const { loanId, clientId } = loans[`${tenant.tenantId}:${loanKey}`];
      return (await q(tenant,
        `INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status,
           recorded_by, servicing_branch_id)
         VALUES ($1,$2,$3,100,(SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date FROM organizations WHERE id=$1)+$4::int,
           'OPEN',$5,$6) RETURNING id, to_char(promised_date,'YYYY-MM-DD') AS day`,
        [tenant.tenantId, loanId, clientId, offset, tenant.ownerId, tenant.branchId])).rows[0] as { id: string; day: string };
    };
    const reminderKey = (p: { id: string; day: string }) => `payment-promise-due:${p.id}:${p.day}`;
    const rows = async (tenant: CashFixture, key: string) => (await q(tenant,
      `SELECT id, created_at FROM notification_outbox WHERE tenant_id=$1 AND deduplication_key=$2`, [tenant.tenantId, key])).rows;
    const remember = (tenant: CashFixture, p: { id: string; day: string }, ageDays: number) =>
      outbox(tenant, 'promise', { ageDays, eventType: 'PAYMENT_PROMISE_DUE', dedupKey: reminderKey(p) });

    // a) Recordatorio entregado hace 121 días por una promesa de hace 120,
    //    purgado; después alguien sube la búsqueda hacia atrás a 180 días.
    const longAgo = await promise(f, 'A', -120);
    await remember(f, longAgo, 121);
    // b) La anticipación era de 30 días al encolarse (hace 100 días, promesa
    //    de hace 70); hoy es de 1.
    const advance = await promise(f, 'B', -70);
    await remember(f, advance, 100);
    // c) Seguimiento reprogramado: la fecha nueva es un recordatorio nuevo.
    const { loanId: loanC, clientId: clientC } = loans[`${f.tenantId}:C`];
    const action = (await q(f,
      `INSERT INTO collection_actions (tenant_id, loan_id, client_id, action_type, outcome, operational_date,
         next_follow_up_date, recorded_by, servicing_branch_id)
       VALUES ($1,$2,$3,'CALL','Reprograma',CURRENT_DATE,
         (SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date FROM organizations WHERE id=$1) - 10,$4,$5)
       RETURNING id, to_char(next_follow_up_date,'YYYY-MM-DD') AS day`,
      [f.tenantId, loanC, clientC, f.ownerId, f.branchId])).rows[0];
    // d) Otra empresa con su propia promesa en ventana.
    const otherPromise = await promise(other, 'A', -5);

    await run({ dryRun: false });
    assert.equal((await rows(f, reminderKey(advance))).length, 1,
      'un recordatorio cuya fecha sigue en la ventana no se purga aunque cambie la anticipación');

    config.NOTIFICATION_LOOKBACK_DAYS = 180;
    try {
      const unsafe = await run({ dryRun: true });
      assert.equal(unsafe.unsafeLookback, true, 'la configuración más larga que el horizonte se advierte');
      await worker.queueScheduledNotifications();
      await worker.queueScheduledNotifications(); // repetido: sin duplicados
    } finally {
      config.NOTIFICATION_LOOKBACK_DAYS = original.lookback;
    }
    assert.equal((await rows(f, reminderKey(longAgo))).length, 0,
      'subir la búsqueda hacia atrás no recrea un recordatorio ya purgado');
    assert.equal((await rows(f, reminderKey(advance))).length, 1, 'sin duplicar el conservado');
    const followUp = `collection-follow-up:${action.id}:${action.day}`;
    assert.equal((await rows(f, followUp)).length, 1, 'el seguimiento dentro de ventana se encola');
    // Reprogramado: la fecha nueva crea su recordatorio; la anterior no se repite.
    await q(f, `UPDATE collection_actions SET next_follow_up_date = next_follow_up_date + 3 WHERE id = $1`, [action.id]);
    // Reasignar el préstamo no cambia la clave: no llega otro aviso al nuevo gestor.
    await q(f, `UPDATE loans SET assigned_to = $2 WHERE tenant_id = $1 AND id = $3`,
      [f.tenantId, f.cashierId, loans[`${f.tenantId}:B`].loanId]);
    await worker.queueScheduledNotifications();
    const moved = (await q(f, `SELECT to_char(next_follow_up_date,'YYYY-MM-DD') AS day FROM collection_actions WHERE id=$1`,
      [action.id])).rows[0].day;
    assert.equal((await rows(f, `collection-follow-up:${action.id}:${moved}`)).length, 1, 'reprogramación legítima');
    assert.equal((await rows(f, followUp)).length, 1, 'la fecha anterior no se duplica');
    assert.equal((await rows(f, reminderKey(advance))).length, 1, 'reasignado: sin aviso duplicado');
    assert.equal((await rows(other, reminderKey(otherPromise))).length, 1, 'la otra empresa recibe el suyo');
    assert.equal((await rows(f, reminderKey(otherPromise))).length, 0, 'sin mezclar empresas');
  });

  // ---------------------------------------------------------------- R7
  await t.test('R7. la limpieza de una empresa no toca la otra y DRY_RUN sigue siendo el predeterminado', async () => {
    await clean(f);
    await clean(other);
    const mine = await outbox(f, 'mine-old', { ageDays: 120 });
    const theirs = await outbox(other, 'theirs-old', { ageDays: 120 });
    config.NOTIFICATION_RETENTION_MODE = 'DRY_RUN';
    const byDefault = await run({});
    assert.equal(byDefault.dryRun, true);
    assert.ok(await exists(f, 'notification_outbox', mine), 'por defecto no borra');
    const real = await run({ dryRun: false });
    assert.equal(forTenant(real, other), undefined, 'solo recorre la empresa pedida');
    assert.equal(await exists(f, 'notification_outbox', mine), false);
    assert.ok(await exists(other, 'notification_outbox', theirs), 'la otra empresa queda intacta');
  });
  // ---------------------------------------------------------------- R8
  await t.test('R8. un error en una empresa revierte su lote y la limpieza sigue con la siguiente', async () => {
    await clean(f);
    await clean(other);
    const failing = await outbox(f, 'fails-on-delete', { ageDays: 120 });
    const theirs = await outbox(other, 'theirs-deletable', { ageDays: 120 });
    // Disparador solo de prueba, en el clúster desechable: simula un error
    // de base al borrar en la primera empresa.
    await pool.query(`CREATE FUNCTION ri_fail_delete() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.deduplication_key LIKE '%-fails-on-delete' THEN RAISE EXCEPTION 'fallo simulado'; END IF;
      RETURN OLD; END $$`);
    await pool.query(`CREATE TRIGGER ri_fail_delete BEFORE DELETE ON notification_outbox
      FOR EACH ROW EXECUTE FUNCTION ri_fail_delete()`);
    try {
      const real = await retention.purgeExpiredNotificationDeliveries({ dryRun: false, tenantIds: [f.tenantId, other.tenantId] });
      assert.equal(forTenant(real, f).errors, 1, 'el error queda contado');
      assert.equal(real.errors, 1);
      assert.ok(await exists(f, 'notification_outbox', failing), 'su lote se revirtió');
      assert.equal(await exists(other, 'notification_outbox', theirs), false, 'la otra empresa se limpió igual');
    } finally {
      await pool.query('DROP TRIGGER IF EXISTS ri_fail_delete ON notification_outbox');
      await pool.query('DROP FUNCTION IF EXISTS ri_fail_delete()');
    }
  });
});
