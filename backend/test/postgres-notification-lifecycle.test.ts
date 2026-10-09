import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server } from 'node:net';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Ciclo de vida de las notificaciones (auditoría 13.1), PostgreSQL real.
 *
 * - Retención del outbox y de las entregas push: plazos, estados excluidos,
 *   deduplicación de recordatorios, simulación sin borrar y empresa aislada.
 * - Recordatorios revalidados al entregar: cuota pagada, pago parcial,
 *   promesa cerrada y seguimiento reprogramado.
 * - Bandeja tras perder acceso: el aviso operativo se muestra sin datos del
 *   recurso; los avisos de seguridad propios siguen intactos.
 * - Correo de seguridad: intención persistida en la transacción, SMTP
 *   después del COMMIT por el worker, con reintentos y sin enviar si la
 *   operación se revierte. Ningún correo real: un servidor TCP local solo
 *   observa si llegó una conexión y el transporte del worker se inyecta.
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

test('PostgreSQL: ciclo de vida y fiabilidad de las notificaciones', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const notifications = await import('../src/modules/notifications/notifications.service.js');
  const worker = await import('../src/modules/notifications/notification-worker.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const users = await import('../src/modules/users/users.service.js');
  const retention = await import('../src/core/database/retention.service.js') as Record<string, any>;
  const observer = new pg.Pool({ connectionString: process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL, max: 2 });

  let f!: CashFixture;
  let other!: CashFixture;
  const ids: Record<string, string> = {};
  const marker = `LC${randomUUID().slice(0, 6)}`;
  let smtpServer!: Server;
  const smtpConnections: Array<{ committedAtConnect: boolean }> = [];
  let authVersionBefore = 0;

  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Ciclo avisos' });
    other = await seedCashTenant(setup, { label: 'Ciclo avisos otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [f.tenantId]);
    // El gestor del préstamo puede ver préstamos, clientes y cobros de su cartera.
    await setup.query(
      `UPDATE roles SET permissions = permissions || ARRAY['notifications.view','loans.view','clients.view','payments.view','portfolio.assigned']::text[]
        WHERE tenant_id = $1 AND id = (SELECT role_id FROM memberships WHERE tenant_id = $1 AND user_id = $2)`,
      [f.tenantId, f.officerId]);
    await insertAssignment(setup, { tenantId: f.tenantId, officerUserId: f.officerId, reason: 'Fixture de cartera',
      effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    await insertAssignment(setup, { tenantId: f.tenantId, officerUserId: f.cashierId, reason: 'Fixture de cartera',
      effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });

    async function loan(key: string, dueOffset: number, total: number) {
      const clientId = randomUUID();
      const loanId = randomUUID();
      ids[`loan${key}`] = loanId;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
           created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,'Cliente','Ciclo','8095550177','ACTIVE','APPROVED',$4,$4,CURRENT_TIMESTAMP,$5,$6,'{}'::jsonb,$7,$7)`,
        [clientId, f.tenantId, `CLI-${clientId.slice(0, 8)}`, f.ownerId, f.officerId, f.policyVersionId, f.branchId]);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
           created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',$5::numeric,0,1,'MONTHLY',(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$6::int,
           0,$5::numeric,'ACTIVE',$7,$8,$9,'{}'::jsonb,$10,$10)`,
        [loanId, f.tenantId, clientId, `${marker}-${key}`, total, dueOffset, f.ownerId, f.officerId, f.policyVersionId, f.branchId]);
      ids[`installment${key}`] = (await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
           total_amount, paid_amount, balance_after, status)
         VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$3::int,$4::numeric,0,$4::numeric,0,0,'PENDING')
         RETURNING id`,
        [f.tenantId, loanId, dueOffset, total])).rows[0].id;
      await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
         VALUES ($1,$2,$3,repeat('a',64),(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-40,$4,'CONFIRMED')`,
        [f.tenantId, loanId, randomUUID(), f.ownerId]);
    }
    await loan('PAID', -5, 300);      // vencida; se pagará completa
    await loan('PARTIAL', -5, 300);   // vencida; recibe un pago parcial
    await loan('MOVED', -5, 300);     // vencida; se reasigna después del aviso

    // Correo habilitado hacia un servidor TCP local que solo observa.
    smtpServer = createServer((socket) => {
      void observer.query('SELECT auth_version FROM users WHERE id = $1', [f.officerId]).then((result) => {
        smtpConnections.push({ committedAtConnect: Number(result.rows[0].auth_version) > authVersionBefore });
        socket.destroy();
      }).catch(() => socket.destroy());
    });
    await new Promise<void>((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
    const port = (smtpServer.address() as AddressInfo).port;
    await setup.query('UPDATE organizations SET email_enabled = true WHERE id = $1', [f.tenantId]);
    await setup.query(
      `INSERT INTO tenant_email_settings (tenant_id, host, port, secure, from_name, from_email, updated_by)
       VALUES ($1,'127.0.0.1',$2,false,'AlgoCrédito','avisos@example.test',$3)`,
      [f.tenantId, port, f.ownerId]);
  } finally {
    setup.release();
  }

  t.after(async () => {
    smtpServer?.close();
    await observer.end();
    const cleanup = await pool.connect();
    try {
      await cleanup.query('DROP TRIGGER IF EXISTS fail_reset_commit ON audit_logs').catch(() => undefined);
      await cleanup.query('DROP FUNCTION IF EXISTS fail_reset_commit()').catch(() => undefined);
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const as = (userId: string, permissions: string[], options: {
    params?: Record<string, string>; query?: Record<string, unknown>; body?: unknown; roleCode?: string;
    membershipId?: string; context?: any;
  } = {}) => ({
    auth: {
      tenantId: f.tenantId, userId, membershipId: options.membershipId,
      role: permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleCode: options.roleCode ?? (permissions.includes('*') ? 'OWNER' : 'CUSTOM'),
      permissions, clientType: 'web'
    },
    branchContext: options.context ?? f.branchContext,
    params: options.params ?? {}, query: options.query ?? {}, body: options.body ?? {},
    get: () => undefined
  }) as unknown as Request;
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (c) => c.query(sql, params));
  const pay = async (key: string, amount: number) => {
    const outcome = await withBranch(f, () => call(postPayments, as(f.ownerId, ['*'], {
      body: { loanId: ids[`loan${key}`], amount, method: 'TRANSFER', reference: `Pago ${key}`,
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
        paymentDate: new Date().toISOString() }
    })));
    assert.equal(outcome.status, 201, JSON.stringify(outcome.body));
  };
  const officerPermissions = ['notifications.view', 'loans.view', 'clients.view', 'payments.view', 'portfolio.assigned'];
  const officerInbox = () => withBranch(f, () => call(notifications.getNotifications,
    as(f.officerId, officerPermissions, { query: { limit: '50' } })));

  // ---------------------------------------------------------------- B
  await t.test('B1. una cuota pagada después de encolar no recibe recordatorio de vencida', async () => {
    await worker.queueScheduledNotifications();
    const queued = (await q(`SELECT aggregate_id FROM notification_outbox
      WHERE tenant_id=$1 AND event_type='INSTALLMENT_OVERDUE' AND status='PENDING'`, [f.tenantId])).rows
      .map((row: any) => row.aggregate_id);
    for (const key of ['PAID', 'PARTIAL', 'MOVED']) assert.ok(queued.includes(ids[`installment${key}`]), key);
    await pay('PAID', 300);
    await pay('PARTIAL', 100);
    await worker.processNotificationOutbox();
    const delivered = (await q(`SELECT resource_id FROM notifications
      WHERE tenant_id=$1 AND event_type='INSTALLMENT_OVERDUE' AND recipient_user_id=$2`, [f.tenantId, f.officerId])).rows
      .map((row: any) => row.resource_id);
    assert.equal(delivered.includes(ids.loanPAID), false, 'la cuota ya pagada no se avisa como vencida');
    assert.ok(delivered.includes(ids.loanPARTIAL), 'con saldo pendiente el aviso sigue siendo válido');
    const outcome = (await q(`SELECT status, last_error FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_id=$2 AND event_type='INSTALLMENT_OVERDUE'`, [f.tenantId, ids.installmentPAID])).rows[0];
    assert.equal(outcome.status, 'PROCESSED', 'tratado y cerrado, no fallido');
    assert.match(String(outcome.last_error), /no vigente/i, 'deja constancia de por qué no se entregó');
  });

  await t.test('B2. una promesa cerrada no recibe recordatorio; una OPEN sí', async () => {
    for (const [status, key] of [['OPEN', 'PARTIAL'], ['KEPT', 'MOVED']] as const) {
      await q(`INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status, recorded_by)
        SELECT $1, loan.id, loan.client_id, 50, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + 1, 'OPEN', $3
          FROM loans loan WHERE loan.id = $2`, [f.tenantId, ids[`loan${key}`], f.ownerId]);
      ids[`promiseStatus${key}`] = status;
    }
    await worker.queueScheduledNotifications();
    // Se cumple una de las dos después de encolar.
    await q(`UPDATE payment_promises SET status='KEPT', resolved_at=CURRENT_TIMESTAMP
      WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, ids.loanMOVED]);
    await worker.processNotificationOutbox();
    const delivered = (await q(`SELECT resource_id FROM notifications
      WHERE tenant_id=$1 AND event_type='PAYMENT_PROMISE_DUE' AND recipient_user_id=$2`, [f.tenantId, f.officerId])).rows
      .map((row: any) => row.resource_id);
    assert.ok(delivered.includes(ids.loanPARTIAL), 'promesa OPEN vigente');
    assert.equal(delivered.includes(ids.loanMOVED), false, 'promesa ya cumplida');
  });

  // ---------------------------------------------------------------- C
  await t.test('C. tras la reasignación la bandeja no expone el préstamo; los avisos de seguridad siguen', async () => {
    const before = await officerInbox();
    const item = (before.body.items as any[]).find((entry) => entry.resourceId === ids.loanMOVED);
    assert.ok(item, 'el gestor recibió el aviso de su préstamo');
    // Un aviso de seguridad propio.
    await q(`INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, affected_user_id, title, body,
        resource_type, deduplication_key)
      VALUES ($1,'PASSWORD_CHANGED','user',$2,'Contraseña actualizada','La contraseña de acceso fue modificada.','profile',$3)`,
      [f.tenantId, f.officerId, `own-security-${marker}`]);
    await worker.processNotificationOutbox();
    await q('UPDATE loans SET assigned_to=$2 WHERE tenant_id=$1 AND id=$3', [f.tenantId, f.cashierId, ids.loanMOVED]);
    const after = await officerInbox();
    assert.equal(after.body.pagination.total, (await officerInbox()).body.pagination.total);
    const hidden = (after.body.items as any[]).find((entry) => entry.id === item.id);
    assert.ok(hidden, 'el aviso sigue en la bandeja (historia), sin contenido protegido');
    const text = JSON.stringify(hidden);
    assert.equal(text.includes(`${marker}-MOVED`), false, 'número de préstamo');
    assert.equal(text.includes(ids.loanMOVED), false, 'identificador del préstamo');
    assert.equal(hidden.restricted, true);
    assert.equal(after.body.unreadCount, before.body.unreadCount + 1, 'el contador no cambia por ocultar (más el aviso propio)');
    const own = (after.body.items as any[]).find((entry) => entry.eventType === 'PASSWORD_CHANGED');
    assert.equal(own?.title, 'Contraseña actualizada', 'el aviso de seguridad propio no se oculta');
    const owner = await withBranch(f, () => call(notifications.getNotifications,
      as(f.ownerId, ['*'], { query: { limit: '50' } })));
    assert.equal((owner.body.items as any[]).some((entry) => entry.restricted), false, 'el propietario conserva acceso');
    // Acceso restaurado legítimamente: vuelve a verse.
    await q('UPDATE loans SET assigned_to=$2 WHERE tenant_id=$1 AND id=$3', [f.tenantId, f.officerId, ids.loanMOVED]);
    const restored = (await officerInbox()).body.items.find((entry: any) => entry.id === item.id);
    assert.equal(restored.resourceId, ids.loanMOVED);
    // Sin el permiso del dominio también se oculta.
    const noLoans = await withBranch(f, () => call(notifications.getNotifications,
      as(f.officerId, ['notifications.view'], { query: { limit: '50' } })));
    assert.equal((noLoans.body.items as any[]).find((entry) => entry.id === item.id).restricted, true);
  });

  // ---------------------------------------------------------------- D
  const resetPassword = () => withBranch(f, () => call(users.postTeamByMembershipIdResetPassword, as(f.ownerId, ['*'], {
    membershipId: randomUUID(),
    params: { membershipId: '' },
    body: { temporaryPassword: 'Temporal-Segura-2026!', requirePasswordChange: true }
  })));
  const officerMembership = async () => (await q(
    'SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2', [f.tenantId, f.officerId])).rows[0].id as string;
  const currentAuthVersion = async () => Number((await observer.query(
    'SELECT auth_version FROM users WHERE id=$1', [f.officerId])).rows[0].auth_version);

  await t.test('D1. el restablecimiento no abre SMTP dentro de su transacción y deja la intención persistida', async () => {
    authVersionBefore = await currentAuthVersion();
    smtpConnections.length = 0;
    const membershipId = await officerMembership();
    const outcome = await withBranch(f, () => call(users.postTeamByMembershipIdResetPassword, as(f.ownerId, ['*'], {
      membershipId: randomUUID(), params: { membershipId },
      body: { temporaryPassword: 'Temporal-Segura-2026!', requirePasswordChange: true }
    })));
    assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(smtpConnections.filter((entry) => !entry.committedAtConnect).length, 0,
      'ninguna conexión SMTP antes del COMMIT');
    const intent = (await q(`SELECT status, attempts FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_type='security_email' AND affected_user_id=$2`, [f.tenantId, f.officerId])).rows;
    assert.equal(intent.length, 1, 'la intención de aviso quedó persistida con la operación');
    assert.equal(intent[0].status, 'PENDING');
    void resetPassword;
  });

  await t.test('D2. el worker envía después del COMMIT, reintenta y registra el resultado', async () => {
    const sent: Array<{ to: string; committed: boolean }> = [];
    let fail = true;
    const transport = {
      async send(_configuration: unknown, message: { to: string; subject: string; text: string }) {
        if (fail) throw new Error('SMTP no disponible (prueba)');
        sent.push({ to: message.to, committed: (await currentAuthVersion()) > authVersionBefore });
        assert.equal(/Temporal-Segura/.test(message.text), false, 'el correo no lleva la contraseña');
      }
    };
    await worker.processSecurityEmails(transport);
    const failed = (await q(`SELECT status, attempts, last_error FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_type='security_email'`, [f.tenantId])).rows[0];
    assert.equal(failed.status, 'FAILED', 'el fallo queda registrado y recuperable');
    assert.equal(failed.attempts, 1);
    await q(`UPDATE notification_outbox SET available_at = CURRENT_TIMESTAMP - interval '1 second'
      WHERE tenant_id=$1 AND aggregate_type='security_email'`, [f.tenantId]);
    fail = false;
    await Promise.all([worker.processSecurityEmails(transport), worker.processSecurityEmails(transport)]);
    assert.equal(sent.length, 1, 'dos workers a la vez envían una sola vez');
    assert.equal(sent[0]!.committed, true, 'el envío ve la operación confirmada');
    const done = (await q(`SELECT status, attempts FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_type='security_email'`, [f.tenantId])).rows[0];
    assert.equal(done.status, 'PROCESSED');
    assert.equal(done.attempts, 2);
    await worker.processSecurityEmails(transport);
    assert.equal(sent.length, 1, 'un aviso entregado no se repite');
  });

  await t.test('D3. un worker caído a mitad del envío se recupera por vencimiento del reclamo', async () => {
    authVersionBefore = await currentAuthVersion();
    const membershipId = await officerMembership();
    await withBranch(f, () => call(users.postTeamByMembershipIdResetPassword, as(f.ownerId, ['*'], {
      membershipId: randomUUID(), params: { membershipId },
      body: { temporaryPassword: 'Otra-Temporal-2026!', requirePasswordChange: true }
    })));
    // Reclamo abandonado: PROCESSING con el plazo del reclamo ya vencido.
    await q(`UPDATE notification_outbox SET status='PROCESSING', attempts = attempts + 1,
        available_at = CURRENT_TIMESTAMP - interval '1 minute'
      WHERE tenant_id=$1 AND aggregate_type='security_email' AND status='PENDING'`, [f.tenantId]);
    const sent: string[] = [];
    await worker.processSecurityEmails({ async send(_c: unknown, message: { to: string }) { sent.push(message.to); } });
    assert.equal(sent.length, 1, 'el aviso abandonado se recupera y se envía');
  });

  await t.test('D4. si la operación se revierte no hay intención ni conexión SMTP', async () => {
    await pool.query(`CREATE FUNCTION fail_reset_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'falla al confirmar (prueba)'; END $$`);
    await pool.query(`CREATE CONSTRAINT TRIGGER fail_reset_commit AFTER INSERT ON audit_logs
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action = 'MEMBER_PASSWORD_RESET')
      EXECUTE FUNCTION fail_reset_commit()`);
    const intentsBefore = (await q(`SELECT count(*)::int AS n FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_type='security_email'`, [f.tenantId])).rows[0].n;
    smtpConnections.length = 0;
    try {
      const membershipId = await officerMembership();
      await assert.rejects(withBranch(f, () => call(users.postTeamByMembershipIdResetPassword, as(f.ownerId, ['*'], {
        membershipId: randomUUID(), params: { membershipId },
        body: { temporaryPassword: 'Revertida-Temporal-2026!', requirePasswordChange: true }
      }))));
    } finally {
      await pool.query('DROP TRIGGER fail_reset_commit ON audit_logs');
      await pool.query('DROP FUNCTION fail_reset_commit()');
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(smtpConnections.length, 0, 'ningún correo de una operación revertida');
    const intentsAfter = (await q(`SELECT count(*)::int AS n FROM notification_outbox
      WHERE tenant_id=$1 AND aggregate_type='security_email'`, [f.tenantId])).rows[0].n;
    assert.equal(intentsAfter, intentsBefore);
  });

  // ---------------------------------------------------------------- A
  await t.test('A. retención: plazos, estados excluidos, deduplicación, simulación y empresa aislada', async () => {
    assert.equal(typeof retention.purgeExpiredNotificationDeliveries, 'function', 'existe la limpieza');
    const insert = async (tenant: CashFixture, key: string, status: string, attempts: number, ageDays: number,
      eventType = 'OPERATIONAL_ALERT', reminderDateOffset?: number) => {
      // Un recordatorio lleva su fecha en la clave, como los del planificador.
      const dedupKey = reminderDateOffset === undefined ? `${marker}-${key}`
        : `payment-promise-due:${marker}-${key}:${(await withTenant(tenant.tenantId, (c) => c.query(
          `SELECT to_char((CURRENT_TIMESTAMP AT TIME ZONE timezone)::date + $2::int, 'YYYY-MM-DD') AS day
             FROM organizations WHERE id = $1`, [tenant.tenantId, reminderDateOffset]))).rows[0].day}`;
      await withTenant(tenant.tenantId, (c) => c.query(
        `INSERT INTO notification_outbox (tenant_id, event_type, aggregate_type, title, body, deduplication_key,
           status, attempts, processed_at, created_at, available_at)
         VALUES ($1,$2,'retention','Retención','x',$3,$4::text,$5,
           CASE WHEN $4::text = 'PROCESSED' THEN CURRENT_TIMESTAMP - make_interval(days => $6) END,
           CURRENT_TIMESTAMP - make_interval(days => $6), CURRENT_TIMESTAMP - make_interval(days => $6))`,
        [tenant.tenantId, eventType, dedupKey, status, attempts, ageDays]));
    };
    await insert(f, 'processed-recent', 'PROCESSED', 1, 30);
    await insert(f, 'processed-old', 'PROCESSED', 1, 120);
    await insert(f, 'failed-terminal-old', 'FAILED', 8, 200);
    await insert(f, 'failed-terminal-recent', 'FAILED', 8, 120);
    await insert(f, 'failed-retry-old', 'FAILED', 3, 400);
    await insert(f, 'pending-old', 'PENDING', 0, 400);
    await insert(f, 'processing-old', 'PROCESSING', 1, 400);
    // Un recordatorio cuya fecha aún cae en la ventana del planificador no
    // se borra: su clave volvería a crearlo.
    await insert(f, 'reminder-in-window', 'PROCESSED', 1, 92, 'PAYMENT_PROMISE_DUE', -60);
    await insert(f, 'reminder-out-of-window', 'PROCESSED', 1, 400, 'PAYMENT_PROMISE_DUE', -399);
    await insert(other, 'other-processed-old', 'PROCESSED', 1, 120);
    const keys = async (tenant: CashFixture) => (await withTenant(tenant.tenantId, (c) => c.query(
      `SELECT deduplication_key AS key FROM notification_outbox WHERE tenant_id=$1 AND deduplication_key LIKE $2`,
      [tenant.tenantId, `%${marker}-%`]))).rows.map((row: any) => row.key.split(`${marker}-`)[1].split(':')[0]);

    const dryRun = await retention.purgeExpiredNotificationDeliveries({ dryRun: true });
    assert.ok(dryRun.outbox.deleteEligible >= 3, `candidatos en simulación: ${JSON.stringify(dryRun.outbox)}`);
    assert.equal((await keys(f)).length, 9, 'la simulación no borra nada');

    const byDefault = await retention.purgeExpiredNotificationDeliveries();
    assert.equal(byDefault.dryRun, true, 'por defecto solo simula: borrar exige NOTIFICATION_RETENTION_MODE=DELETE');
    assert.equal((await keys(f)).length, 9);
    const [first, second] = await Promise.all([
      retention.purgeExpiredNotificationDeliveries({ dryRun: false }),
      retention.purgeExpiredNotificationDeliveries({ dryRun: false })
    ]);
    assert.ok(first.skipped || second.skipped, 'dos limpiezas a la vez: una cede');
    const remaining = await keys(f);
    for (const gone of ['processed-old', 'failed-terminal-old', 'reminder-out-of-window']) {
      assert.equal(remaining.includes(gone), false, `${gone} se purga`);
    }
    for (const kept of ['processed-recent', 'failed-terminal-recent', 'failed-retry-old', 'pending-old',
      'processing-old', 'reminder-in-window']) {
      assert.ok(remaining.includes(kept), `${kept} se conserva`);
    }
    // La otra empresa tiene su propio plazo; la limpieza no la mezcla.
    assert.equal((await keys(other)).length, 0, 'su evento vencido también se purgó, dentro de su empresa');
    // Un aviso que sigue en la bandeja retiene su evento (FK RESTRICT).
    const referenced = (await q(`SELECT count(*)::int AS n FROM notification_outbox outbox
      WHERE outbox.tenant_id=$1 AND EXISTS (SELECT 1 FROM notifications n WHERE n.outbox_id = outbox.id)`, [f.tenantId])).rows[0].n;
    assert.ok(referenced > 0, 'los eventos con avisos en bandeja se conservan');
    // La auditoría no se toca.
    const audits = (await q(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    assert.ok(audits > 0);
  });
});
