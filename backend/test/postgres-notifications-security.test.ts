import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Notificaciones — PostgreSQL real, cobros reales, worker real y handlers
 * reales de la bandeja.
 *
 * - Destinatarios: solo quien puede ver el recurso cuando se entrega el aviso
 *   (permiso del dominio, sucursal y cartera asignada), como al abrirlo.
 * - Contenido: la bandeja no expone la metadata técnica de la auditoría
 *   (ubicación exacta, clave de idempotencia, dispositivo, caja).
 * - Bandeja: dueño, empresa, contador, marcar leída y abrir con revalidación.
 * - Integridad: un cobro revertido no deja aviso; un evento defectuoso no
 *   bloquea al resto de la cola.
 * - Recordatorios: las promesas abiertas generan su aviso.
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

test('PostgreSQL: notificaciones — destinatarios, privacidad, bandeja e integridad', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const notifications = await import('../src/modules/notifications/notifications.service.js');
  const worker = await import('../src/modules/notifications/notification-worker.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');

  let f!: CashFixture;
  let other!: CashFixture;
  let north = '';
  const adminId = randomUUID();
  const portfolioUserId = randomUUID();
  const marker = `NT${randomUUID().slice(0, 6)}`;
  const ids: Record<string, string> = {};
  const membership: Record<string, string> = {};
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Notificaciones' });
    other = await seedCashTenant(setup, { label: 'Notificaciones otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Norte', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    // ADMIN de la sucursal principal (sin `branches.view-all`, que solo concede el propietario).
    const adminRole = randomUUID();
    const portfolioRole = randomUUID();
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash) VALUES
         ($1,'Admin Principal',$2,$3,'integration-test'), ($4,'Gestor Cartera',$5,$6,'integration-test')`,
      [adminId, `adm-${marker.toLowerCase()}`, `adm-${marker.toLowerCase()}@example.test`, portfolioUserId, `gc-${marker.toLowerCase()}`, `gc-${marker.toLowerCase()}@example.test`]);
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner) VALUES
         ($1,$2,'ADMIN','Administrador',ARRAY['notifications.view','loans.view','clients.view','payments.view','branches.view','organization.manage']::text[],true,false),
         ($3,$2,'CUSTOM_${marker.toUpperCase()}','Gestor de cartera',ARRAY['notifications.view','loans.view','clients.view','payments.view','portfolio.assigned']::text[],false,false)`,
      [adminRole, f.tenantId, portfolioRole]);
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'ADMIN',$3), ($1,$4,'CUSTOM',$5)`,
      [f.tenantId, adminId, adminRole, portfolioUserId, portfolioRole]);
    for (const userId of [adminId, portfolioUserId]) {
      await setup.query(
        `INSERT INTO user_branch_assignments (tenant_id, user_id, branch_id, is_primary, assigned_by)
         SELECT $1,$2,$3,true,$4
          WHERE NOT EXISTS (SELECT 1 FROM user_branch_assignments
                             WHERE tenant_id=$1 AND user_id=$2 AND revoked_at IS NULL)`,
        [f.tenantId, userId, f.branchId, f.ownerId]);
    }
    const assigned = (await setup.query(
      `SELECT user_id, array_agg(branch_id) AS branches FROM user_branch_assignments
        WHERE tenant_id=$1 AND user_id = ANY($2::uuid[]) AND revoked_at IS NULL GROUP BY user_id`,
      [f.tenantId, [adminId, portfolioUserId]])).rows;
    for (const row of assigned) assert.deepEqual(row.branches, [f.branchId], 'solo la sucursal principal');
    for (const row of (await setup.query('SELECT id, user_id FROM memberships WHERE tenant_id=$1', [f.tenantId])).rows) {
      membership[row.user_id] = row.id;
    }
    for (const officerUserId of [f.officerId, portfolioUserId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture de cartera',
        effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    // Avisos de cobros: propietario, ADMIN, gestor asignado y el rol de cartera.
    await setup.query(
      `INSERT INTO notification_event_settings (tenant_id, event_type, enabled, is_mandatory, advance_days, audiences)
       VALUES ($1,'PAYMENT_RECEIVED',true,false,0,$2::jsonb)
       ON CONFLICT (tenant_id, event_type) DO UPDATE SET audiences = EXCLUDED.audiences`,
      [f.tenantId, JSON.stringify([{ type: 'OWNER' }, { type: 'ADMIN' }, { type: 'ASSIGNED_COLLECTOR' },
        { type: 'ROLE', roleId: portfolioRole }])]);

    async function loan(key: string, branch: string, assignedTo: string | null) {
      const clientId = randomUUID();
      const loanId = randomUUID();
      ids[`loan${key}`] = loanId;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
           created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,'Cliente','Aviso','8095550199','ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,$5,'{}'::jsonb,$6,$6)`,
        [clientId, f.tenantId, `CLI-${clientId.slice(0, 8)}`, f.ownerId, f.policyVersionId, branch]);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
           created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',1000,0,1,'MONTHLY',(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+20,
           0,1000,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
        [loanId, f.tenantId, clientId, `${marker}-${key}`, f.ownerId, assignedTo, f.policyVersionId, branch]);
      await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
           total_amount, paid_amount, balance_after, status)
         VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+20,1000,0,1000,0,0,'PENDING')`,
        [f.tenantId, loanId]);
      await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
         VALUES ($1,$2,$3,repeat('a',64),(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-10,$4,'CONFIRMED')`,
        [f.tenantId, loanId, randomUUID(), f.ownerId]);
    }
    await loan('MAIN', f.branchId, f.officerId);
    await loan('NORTH', north, null);
    await loan('OTHERS', f.branchId, f.officerId);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f.ownerId, f.officerId, f.cashierId, other.ownerId, other.officerId, other.cashierId, adminId, portfolioUserId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const northContext = { ...f.branchContext, mode: 'BRANCH' as const, branchId: north,
    allowedBranchIds: [f.branchId, north], branches: [...f.branchContext.branches,
      { id: north, code: 'NORTE', name: 'Norte', isMain: false, isPrimary: false }] };
  const mainContext = { ...f.branchContext, mode: 'BRANCH' as const, branchId: f.branchId,
    allowedBranchIds: [f.branchId, north] };
  const as = (userId: string, permissions: string[], options: {
    params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; context?: any;
    roleCode?: string; tenant?: CashFixture;
  } = {}) => ({
    auth: {
      tenantId: (options.tenant ?? f).tenantId, userId, membershipId: membership[userId],
      role: permissions.includes('*') ? 'OWNER' : 'CUSTOM', roleCode: options.roleCode ?? (permissions.includes('*') ? 'OWNER' : 'CUSTOM'),
      permissions, clientType: 'web'
    },
    branchContext: options.context ?? f.branchContext,
    params: options.params ?? {}, query: options.query ?? {}, body: options.body ?? {},
    get: (name: string) => (name.toLowerCase() === 'idempotency-key' ? undefined : undefined)
  }) as unknown as Request;

  async function pay(key: string, context: any, extra: Record<string, unknown> = {}) {
    const outcome = await withBranch({ ...f, branchContext: context }, () => call(postPayments, as(f.ownerId, ['*'], {
      context,
      body: { loanId: ids[`loan${key}`], amount: 100, method: 'TRANSFER', reference: `Transferencia ${key}`,
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
        paymentDate: new Date().toISOString(), ...extra }
    })));
    assert.equal(outcome.status, 201, JSON.stringify(outcome.body));
    ids[`payment${key}`] = outcome.body.id ?? outcome.body.payment?.id;
    return outcome;
  }

  const inbox = (userId: string, permissions: string[], roleCode = 'CUSTOM', tenant = f) =>
    withBranch(tenant, () => call(notifications.getNotifications,
      as(userId, permissions, { roleCode, tenant, query: { limit: '50' } })));
  const paymentIdsIn = (outcome: Outcome) => (outcome.body.items as Array<{ resourceId: string }>).map((item) => item.resourceId);

  await t.test('0. cobros reales y entrega por el worker', async () => {
    await pay('MAIN', mainContext, { latitude: 18.4861, longitude: -69.9312 });
    await pay('NORTH', northContext);
    await pay('OTHERS', mainContext);
    const branches = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT id, collection_branch_id AS b FROM payments WHERE id = ANY($1::uuid[])',
      [[ids.paymentMAIN, ids.paymentNORTH]]))).rows;
    assert.equal(branches.find((row: any) => row.id === ids.paymentNORTH)?.b, north, 'el cobro del norte es de la sucursal norte');
    await withTenant(f.tenantId, (c) => c.query('UPDATE loans SET assigned_to=$2 WHERE id=$1',
      [ids.loanOTHERS, portfolioUserId]));
    await worker.processNotificationOutbox();
  });

  await t.test('1. el propietario recibe todos los avisos de cobro', async () => {
    const owner = await inbox(f.ownerId, ['*'], 'OWNER');
    for (const key of ['MAIN', 'NORTH', 'OTHERS']) assert.ok(paymentIdsIn(owner).includes(ids[`payment${key}`]), key);
  });

  await t.test('2. ADMIN de una sucursal no recibe avisos de cobros de otra', async () => {
    const admin = await inbox(adminId, ['notifications.view', 'payments.view'], 'ADMIN');
    assert.ok(paymentIdsIn(admin).includes(ids.paymentMAIN));
    assert.equal(paymentIdsIn(admin).includes(ids.paymentNORTH), false, 'aviso de la sucursal norte');
  });

  await t.test('3. cartera asignada: el rol configurado solo recibe su cartera', async () => {
    const limited = await inbox(portfolioUserId, ['notifications.view', 'payments.view', 'portfolio.assigned']);
    assert.equal(paymentIdsIn(limited).includes(ids.paymentMAIN), false, 'cobro de la cartera de otro gestor');
    assert.ok(paymentIdsIn(limited).includes(ids.paymentOTHERS), 'su propia cartera sí le llega');
  });

  await t.test('4. la bandeja no expone la metadata técnica del cobro', async () => {
    const admin = await inbox(adminId, ['notifications.view', 'payments.view'], 'ADMIN');
    const item = (admin.body.items as Array<any>).find((entry) => entry.resourceId === ids.paymentMAIN);
    assert.ok(item);
    const text = JSON.stringify(item);
    for (const forbidden of ['18.4861', '-69.9312', 'idempotencyKey', 'deviceId', 'cashSessionId', 'location']) {
      assert.equal(text.includes(forbidden), false, `la bandeja expone ${forbidden}`);
    }
    assert.match(item.body, /DOP 100\.00/, 'el importe y la moneda del cobro confirmado');
    const stored = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT metadata FROM notifications WHERE tenant_id=$1 AND resource_id=$2 LIMIT 1', [f.tenantId, ids.paymentMAIN]))).rows[0];
    assert.equal(JSON.stringify(stored.metadata).includes('18.4861'), false, 'tampoco se guarda en la notificación');
  });

  await t.test('5. bandeja: dueño, contador, marcar leída y otra empresa', async () => {
    const owner = await inbox(f.ownerId, ['*'], 'OWNER');
    const mine = owner.body.items[0];
    const counts = await withBranch(f, () => call(notifications.getUnreadCount, as(f.ownerId, ['*'], { roleCode: 'OWNER' })));
    assert.equal(counts.body.unreadCount, owner.body.unreadCount, 'contador y listado coinciden');
    // Lo que pide acción también coincide entre la lista y el icono, en
    // cualquier bandeja: una alerta operativa sin leer cuenta en ambos.
    await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO notifications (tenant_id, recipient_user_id, event_type, title, body)
       VALUES ($1,$2,'OPERATIONAL_ALERT','Alerta de prueba','x')`, [f.tenantId, f.ownerId]));
    const withAction = await inbox(f.ownerId, ['*'], 'OWNER');
    const recount = await withBranch(f, () => call(notifications.getUnreadCount, as(f.ownerId, ['*'], { roleCode: 'OWNER' })));
    assert.ok(recount.body.actionCount >= 1);
    assert.equal(withAction.body.actionCount, recount.body.actionCount, 'acción: lista e icono coinciden');
    const infoOnly = await withBranch(f, () => call(notifications.getNotifications,
      as(f.ownerId, ['*'], { roleCode: 'OWNER', query: { limit: '50', category: 'INFO' } })));
    assert.equal(infoOnly.body.actionCount, recount.body.actionCount, 'la bandeja elegida no cambia el contador de acción');
    const otherCounts = await withBranch(other, () => call(notifications.getNotifications,
      as(other.ownerId, ['*'], { roleCode: 'OWNER', tenant: other, query: { limit: '50' } })));
    assert.equal(otherCounts.body.actionCount, 0, 'otra empresa no cuenta avisos ajenos');
    const foreignOpen = await withBranch(f, () => call(notifications.postOpenNotification,
      as(adminId, ['notifications.view', 'payments.view'], { roleCode: 'ADMIN', params: { notificationId: mine.id } })));
    assert.equal(foreignOpen.status, 404, 'abrir el aviso de otra persona');
    const stillUnread = (await withTenant(f.tenantId, (c) => c.query(
      'SELECT read_at FROM notifications WHERE id=$1', [mine.id]))).rows[0].read_at;
    assert.equal(stillUnread, null, 'no se marcó como leída');
    const otherInbox = await inbox(other.ownerId, ['*'], 'OWNER', other);
    assert.equal(paymentIdsIn(otherInbox).some((id) => Object.values(ids).includes(id)), false, 'otra empresa');
    const opened = await withBranch(f, () => call(notifications.postOpenNotification,
      as(f.ownerId, ['*'], { roleCode: 'OWNER', params: { notificationId: mine.id } })));
    assert.equal(opened.status, 200);
    const adminItem = (await inbox(adminId, ['notifications.view', 'payments.view'], 'ADMIN')).body.items[0].id;
    const revoked = await withBranch(f, () => call(notifications.postOpenNotification,
      as(adminId, ['notifications.view'], { roleCode: 'ADMIN', params: { notificationId: adminItem } })));
    assert.equal(revoked.status, 403, 'sin permiso vigente el enlace no abre el recurso');
  });

  await t.test('6. un cobro revertido no deja aviso', async () => {
    const before = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT count(*)::int AS n FROM notification_outbox WHERE tenant_id=$1 AND event_type='PAYMENT_RECEIVED'`,
      [f.tenantId]))).rows[0].n;
    const failed = await withBranch({ ...f, branchContext: mainContext }, () => call(postPayments, as(f.ownerId, ['*'], {
      context: mainContext,
      body: { loanId: ids.loanMAIN, amount: 999999, method: 'TRANSFER', reference: 'Excede el saldo',
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
        paymentDate: new Date().toISOString() }
    })));
    assert.ok(failed.status >= 400, `status ${failed.status}`);
    const after = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT count(*)::int AS n FROM notification_outbox WHERE tenant_id=$1 AND event_type='PAYMENT_RECEIVED'`,
      [f.tenantId]))).rows[0].n;
    assert.equal(after, before, 'ningún aviso de un cobro que no se confirmó');
  });

  await t.test('7. un evento defectuoso no bloquea al resto de la cola', async () => {
    await withTenant(f.tenantId, async (c) => {
      await c.query(
        `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, resource_type,
           metadata, deduplication_key)
         VALUES ($1,'PAYMENT_RECEIVED','payment','Defectuoso','x','payment',$2::jsonb,$3),
                ($1,'OPERATIONAL_ALERT','operational_alert','Alerta sana','Revisar','operational_alert','{}'::jsonb,$4)`,
        [f.tenantId, JSON.stringify({ loanId: 'no-es-un-uuid' }), `poison-${marker}`, `healthy-${marker}`]);
    });
    await worker.processNotificationOutbox().catch(() => undefined);
    const rows = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT deduplication_key AS key, status, attempts FROM notification_outbox
        WHERE tenant_id=$1 AND deduplication_key = ANY($2::text[])`,
      [f.tenantId, [`poison-${marker}`, `healthy-${marker}`]]))).rows;
    const healthy = rows.find((row: any) => row.key === `healthy-${marker}`);
    const poison = rows.find((row: any) => row.key === `poison-${marker}`);
    assert.equal(healthy?.status, 'PROCESSED', 'el evento sano se entrega');
    assert.equal(poison?.status, 'FAILED', 'el defectuoso queda fallido con su intento contado');
    assert.equal(poison?.attempts, 1);
  });

  await t.test('8. una promesa abierta genera su recordatorio', async () => {
    await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status, recorded_by)
       SELECT $1, loan.id, loan.client_id, 250, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + 1, 'OPEN', $3
         FROM loans loan WHERE loan.id = $2`,
      [f.tenantId, ids.loanMAIN, f.ownerId]));
    await worker.queueScheduledNotifications();
    const queued = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT body FROM notification_outbox WHERE tenant_id=$1 AND event_type='PAYMENT_PROMISE_DUE'`, [f.tenantId]))).rows;
    assert.equal(queued.length, 1, 'recordatorio de la promesa abierta');
    assert.match(queued[0].body, /DOP 250/);
  });
});
