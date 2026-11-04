import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Comunicaciones por correo a clientes y socios, PostgreSQL real.
 *
 * Cobros y anulaciones con sus servicios reales, worker real y transporte SMTP
 * inyectado: ningún correo real. Las operaciones de ahorro tienen su propia suite.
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

test('PostgreSQL 186: comunicaciones por correo a clientes y socios', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const service = await import('../src/modules/communications/communications.service.js');
  const worker = await import('../src/modules/communications/communications.worker.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { SmtpError } = await import('../src/shared/smtp-client.js');

  let f!: CashFixture;
  let other!: CashFixture;
  const marker = `CM${randomUUID().slice(0, 6)}`;
  const loans = new Map<string, string>();
  const clients = new Map<string, string>();

  async function addLoan(setup: any, fx: CashFixture, key: string, email: string | null, assigned: string, dueOffset = -5) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    loans.set(key, loanId);
    clients.set(key, clientId);
    await setup.query(
      `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, email, status, approval_status,
         created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,'Cliente',$4,'8095550177',$5,'ACTIVE','APPROVED',$6,$6,CURRENT_TIMESTAMP,$7,$8,'{}'::jsonb,$9,$9)`,
      [clientId, fx.tenantId, `CLI-${clientId.slice(0, 8)}`, key, email, fx.ownerId, assigned, fx.policyVersionId, fx.branchId]);
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
         created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',1000::numeric,0,1,'MONTHLY',(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$5::int,
         0,1000::numeric,'ACTIVE',$6,$7,$8,'{}'::jsonb,$9,$9)`,
      [loanId, fx.tenantId, clientId, `${marker}-${key}`, dueOffset, fx.ownerId, assigned, fx.policyVersionId, fx.branchId]);
    await setup.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
         total_amount, paid_amount, balance_after, status)
       VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$3::int,1000::numeric,0,1000::numeric,0,0,'PENDING')`,
      [fx.tenantId, loanId, dueOffset]);
    await setup.query(
      `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date, disbursed_by, status)
       VALUES ($1,$2,$3,repeat('a',64),(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-40,$4,'CONFIRMED')`,
      [fx.tenantId, loanId, randomUUID(), fx.ownerId]);
  }

  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Comunicaciones' });
    other = await seedCashTenant(setup, { label: 'Comunicaciones otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query('UPDATE organizations SET cash_module_enabled = false, email_enabled = true WHERE id = $1', [f.tenantId]);
    await setup.query(
      `INSERT INTO tenant_email_settings (tenant_id, host, port, secure, from_name, from_email, updated_by)
       VALUES ($1,'127.0.0.1',1,false,'Empresa','avisos@example.test',$2)`, [f.tenantId, f.ownerId]);
    for (const officerUserId of [f.officerId, f.cashierId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture de cartera',
        effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    for (const [key, email, assigned] of [
      ['A', 'ana@cliente.test', f.officerId], ['B', 'beto@cliente.test', f.officerId], ['C', 'carla@cliente.test', f.officerId],
      ['D', 'dario@cliente.test', f.officerId], ['E', 'elsa@cliente.test', f.officerId], ['F', 'fede@cliente.test', f.officerId],
      ['G', 'gina@cliente.test', f.cashierId], ['H', 'hugo@cliente.test', f.officerId], ['I', 'ines@cliente.test', f.officerId],
      ['J', 'juan@cliente.test', f.officerId], ['K', 'kira@cliente.test', f.officerId],
      ['NOMAIL', null, f.officerId], ['BAD', 'correo sin formato', f.officerId]
    ] as const) await addLoan(setup, f, key, email, assigned);
    await addLoan(setup, f, 'REMIND', 'rita@cliente.test', f.officerId, 3);
    await addLoan(setup, f, 'REMINDPAID', 'raul@cliente.test', f.officerId, 3);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [other.tenantId]);
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [other.tenantId]);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await cleanup.query('DROP TRIGGER IF EXISTS fail_communication_payment ON audit_logs').catch(() => undefined);
      await cleanup.query('DROP FUNCTION IF EXISTS fail_communication_payment()').catch(() => undefined);
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const as = (userId: string, permissions: string[], options: { params?: Record<string, string>; body?: unknown; query?: unknown; tenantId?: string; context?: unknown } = {}) => ({
    auth: {
      tenantId: options.tenantId ?? f.tenantId, userId,
      role: permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleCode: permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      permissions, clientType: 'web'
    },
    branchContext: options.context ?? f.branchContext,
    params: options.params ?? {}, query: options.query ?? {}, body: options.body ?? {},
    get: () => undefined
  }) as unknown as Request;
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (c) => c.query(sql, params));
  const owner = (options: Parameters<typeof as>[2] = {}) => as(f.ownerId, ['*'], options);
  const refused = async (work: Promise<unknown> | unknown, status: number, code?: string) => {
    try {
      await work;
    } catch (error: any) {
      assert.equal(error.status, status, JSON.stringify(error));
      if (code) assert.equal(error.code, code);
      return;
    }
    assert.fail('debía rechazarse');
  };

  const pay = async (key: string, amount = 400): Promise<string> => {
    const outcome = await withBranch(f, () => call(postPayments, owner({
      body: { loanId: loans.get(key), amount, method: 'TRANSFER', reference: `Pago ${key}`,
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
        paymentDate: new Date().toISOString() }
    })));
    assert.equal(outcome.status, 201, JSON.stringify(outcome.body));
    return outcome.body.id ?? outcome.body.payment?.id;
  };
  const voidPayment = async (id: string) => {
    const outcome = await withBranch(f, () => call(postPaymentVoid, owner({ params: { id }, body: { reason: 'Motivo interno confidencial de la prueba' } })));
    assert.ok(outcome.status < 300, JSON.stringify(outcome.body));
  };
  const collector = () => {
    const sent: any[] = [];
    return { sent, transport: { send: async (_c: unknown, message: any) => { sent.push(message); } } };
  };
  const version = async (eventCode: string) => Number((await q(`SELECT version FROM client_communication_rules WHERE tenant_id=$1 AND event_code=$2`, [f.tenantId, eventCode])).rows[0]?.version ?? 0);
  const setRule = async (eventCode: string, on: boolean, extra: Record<string, unknown> = {}) =>
    service.saveRule(owner({ params: { eventCode }, body: { enabled: on, expectedVersion: await version(eventCode), ...extra } }));
  const items = (paymentId: string) => q(
    `SELECT event_code AS code, status, attempts, last_error AS reason, recipient_masked AS recipient, payload, trigger_kind AS trigger
       FROM client_communications WHERE tenant_id=$1 AND entity_type='payment' AND entity_id=$2 ORDER BY created_at, id`,
    [f.tenantId, paymentId]).then((result) => result.rows);
  const run = (transport: { send: (...args: any[]) => Promise<void> }) => worker.processClientCommunications(transport as never);
  const status = (id: string, userId = f.ownerId, permissions = ['*']) => withBranch(f, () => service.receiptEmailStatus(as(userId, permissions, { params: { id } })));
  const manual = (id: string, userId = f.ownerId, permissions = ['*']) => withBranch(f, () => service.sendReceiptEmail(as(userId, permissions, { params: { id } })));

  await t.test('01 sin activar: el pago sigue y no hay correo ni filas', async () => {
    const paymentId = await pay('A');
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 0);
    assert.equal((await items(paymentId)).length, 0);
    const current = await status(paymentId);
    assert.equal(current.state, 'NONE');
    assert.equal(current.automaticEnabled, false);
    assert.equal(current.recipient, 'a***@cliente.test');
    const settings = await service.settings(owner());
    assert.equal(settings.events.find((event: any) => event.code === 'PAYMENT_RECEIPT').enabled, false);
    assert.equal(settings.outbound.ready, true);
  });

  await t.test('02 activar no envía el pasado; el pago nuevo sale con PDF y sin datos de más', async () => {
    const earlier = (await q(`SELECT entity_id AS id FROM audit_logs WHERE tenant_id=$1 AND action='PAYMENT_RECEIVED' LIMIT 1`, [f.tenantId])).rows[0].id;
    await setRule('PAYMENT_RECEIPT', true);
    const { sent, transport } = collector();
    await run(transport);
    assert.equal((await items(earlier)).length, 0, 'lo anterior a activar no se envía');
    const paymentId = await pay('B');
    await run(transport);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'beto@cliente.test');
    assert.equal(sent[0].attachments[0].content.subarray(0, 4).toString(), '%PDF');
    const receipt = (await q(`SELECT receipt_number AS number FROM payment_receipts WHERE tenant_id=$1 AND payment_id=$2`, [f.tenantId, paymentId])).rows[0];
    assert.equal(sent[0].attachments[0].filename, `${receipt.number}.pdf`);
    assert.match(sent[0].subject, new RegExp(receipt.number));
    assert.match(sent[0].text, /DOP 400\.00/);
    const [row] = await items(paymentId);
    assert.equal(row.status, 'ACCEPTED');
    assert.equal(row.recipient, 'b***@cliente.test');
    assert.equal(JSON.stringify(row).includes('beto@cliente.test'), false, 'el historial no guarda el correo completo');
    assert.equal((await status(paymentId)).state, 'SENT');
    await run(transport);
    assert.equal(sent.length, 1, 'aceptado no se repite');
  });

  await t.test('03 cliente sin correo o inválido: operación normal, NO_RECIPIENT, sin SMTP; agregar correo no reenvía', async () => {
    const noMail = await pay('NOMAIL');
    const bad = await pay('BAD');
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 0);
    for (const id of [noMail, bad]) {
      const [row] = await items(id);
      assert.equal(row.status, 'NO_RECIPIENT');
      assert.equal(row.reason, 'El cliente no tiene correo registrado; no se enviará notificación.');
      const current = await status(id);
      assert.equal(current.state, 'NO_RECIPIENT');
      assert.equal(current.hasEmail, false);
      assert.equal(current.canSend, false);
      await refused(manual(id), 409, 'CLIENT_EMAIL_MISSING');
      assert.equal((await q(`SELECT status::text AS s FROM payments WHERE tenant_id=$1 AND id=$2`, [f.tenantId, id])).rows[0].s, 'CONFIRMED');
    }
    await q(`UPDATE clients SET email='ahora@cliente.test' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, clients.get('NOMAIL')]);
    await run(transport);
    assert.equal(sent.length, 0, 'un correo agregado después no reenvía lo histórico');
    assert.equal((await status(noMail)).canSend, true);
    await manual(noMail);
    await run(transport);
    assert.equal(sent.length, 1, 'solo una acción explícita lo envía');
    assert.equal(sent[0].to, 'ahora@cliente.test');
    assert.equal((await items(noMail)).at(-1).trigger, 'MANUAL');
  });

  await t.test('04 fallo del proveedor: el cobro sigue, reintenta y dos workers envían una vez; reclamo y rechazo definitivo', async () => {
    const paymentId = await pay('C');
    await run({ send: async () => { throw new SmtpError('El servidor respondió 451 en body.', 'body'); } });
    let [row] = await items(paymentId);
    assert.equal(row.status, 'RETRYING');
    assert.equal(row.attempts, 1);
    assert.equal(row.reason.includes('ana'), false);
    assert.equal((await status(paymentId)).state, 'RETRYING');
    assert.equal((await q(`SELECT status::text AS s FROM payments WHERE tenant_id=$1 AND id=$2`, [f.tenantId, paymentId])).rows[0].s, 'CONFIRMED');
    await q(`UPDATE client_communications SET available_at=CURRENT_TIMESTAMP - interval '1 second' WHERE tenant_id=$1 AND entity_id=$2`, [f.tenantId, paymentId]);
    const { sent, transport } = collector();
    await Promise.all([run(transport), run(transport)]);
    assert.equal(sent.length, 1);
    [row] = await items(paymentId);
    assert.equal(row.status, 'ACCEPTED');

    const abandoned = await pay('H');
    await run({ send: async () => { throw new SmtpError('El servidor respondió 451 en body.', 'body'); } });
    await q(`UPDATE client_communications SET status='PROCESSING', available_at=CURRENT_TIMESTAMP - interval '1 minute' WHERE tenant_id=$1 AND entity_id=$2`, [f.tenantId, abandoned]);
    await run(transport); // recupera a RETRYING
    await q(`UPDATE client_communications SET available_at=CURRENT_TIMESTAMP - interval '1 second' WHERE tenant_id=$1 AND entity_id=$2 AND status='RETRYING'`, [f.tenantId, abandoned]);
    await run(transport);
    assert.equal(sent.length, 2, 'caída durante el envío: se recupera por vencimiento');

    const rejected = await pay('I');
    await run({ send: async () => { throw new SmtpError('El servidor respondió 550 en rcpt-to.', 'rcpt-to'); } });
    assert.equal((await items(rejected))[0].status, 'FAILED', 'un buzón rechazado no se reintenta');

    const exhausted = await pay('J');
    await q(`SELECT 1`);
    await run({ send: async () => { throw new SmtpError('El servidor respondió 451 en body.', 'body'); } });
    await q(`UPDATE client_communications SET attempts=7, available_at=CURRENT_TIMESTAMP - interval '1 second' WHERE tenant_id=$1 AND entity_id=$2`, [f.tenantId, exhausted]);
    await run({ send: async () => { throw new SmtpError('El servidor respondió 451 en body.', 'body'); } });
    const [last] = await items(exhausted);
    assert.deepEqual([last.status, last.attempts], ['FAILED', 8]);
    assert.equal((await status(exhausted)).state, 'FAILED');
  });

  await t.test('05 correo apagado: NOT_CONFIGURED y al encender no salen acumulados', async () => {
    await q('UPDATE organizations SET email_enabled = false WHERE id = $1', [f.tenantId]);
    const paymentId = await pay('D');
    const { sent, transport } = collector();
    await run(transport);
    assert.equal((await items(paymentId))[0].status, 'NOT_CONFIGURED');
    await refused(manual(paymentId), 409, 'OUTBOUND_EMAIL_DISABLED');
    await q('UPDATE organizations SET email_enabled = true WHERE id = $1', [f.tenantId]);
    await run(transport);
    assert.equal(sent.length, 0);
  });

  await t.test('06 preferencia: quien pidió no recibir correos no los recibe; queda constancia y auditoría', async () => {
    const clientId = clients.get('K')!;
    await withBranch(f, () => service.saveClientPreference(owner({ params: { clientId }, body: { emailOptOut: true, reason: 'Lo pidió en sucursal' } })));
    const pref = await withBranch(f, () => service.clientPreference(owner({ params: { clientId } })));
    assert.deepEqual([pref.emailOptOut, pref.hasEmail], [true, true]);
    assert.equal((await q(`SELECT 1 FROM audit_logs WHERE tenant_id=$1 AND action='CLIENT_COMMUNICATION_PREFERENCE_UPDATED' AND entity_id=$2`, [f.tenantId, clientId])).rowCount, 1);
    const paymentId = await pay('K');
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 0);
    assert.equal((await items(paymentId))[0].status, 'OPTED_OUT');
    assert.equal((await status(paymentId)).canSend, false);
    await refused(manual(paymentId), 409, 'CLIENT_EMAIL_OPTED_OUT');
  });

  await t.test('07 anulación: antes de enviar no sale nada; después se avisa, sin motivo interno ni adjunto', async () => {
    const early = await pay('E', 100);
    await voidPayment(early);
    const first = collector();
    await run(first.transport);
    await run(first.transport);
    await q(`UPDATE client_communications SET available_at=CURRENT_TIMESTAMP - interval '1 second' WHERE tenant_id=$1 AND entity_id=$2 AND status='RETRYING'`, [f.tenantId, early]);
    await run(first.transport);
    assert.equal(first.sent.length, 0, 'ni comprobante ni aviso de algo que nunca recibió');
    const earlyItems = await items(early);
    assert.ok(earlyItems.every((row: any) => row.status === 'SKIPPED'), JSON.stringify(earlyItems));
    await refused(manual(early), 409, 'PAYMENT_VOIDED');

    const late = await pay('E', 200);
    const second = collector();
    await run(second.transport);
    assert.equal(second.sent.length, 1);
    await setRule('PAYMENT_RECEIPT', false);
    await voidPayment(late);
    await run(second.transport);
    assert.equal(second.sent.length, 2, 'apagar el comprobante no deja sin aviso a quien ya lo recibió');
    const notice = second.sent[1];
    assert.match(notice.subject, /anulado/);
    assert.equal(notice.attachments, undefined);
    assert.equal(notice.text.includes('confidencial'), false);
    await setRule('PAYMENT_RECEIPT', true);
  });

  await t.test('08 caída antes del COMMIT: un cobro revertido no deja comunicación', async () => {
    const admin = await pool.connect();
    try {
      await admin.query(`CREATE FUNCTION fail_communication_payment() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'falla al confirmar (prueba)'; END $$`);
      await admin.query(`CREATE CONSTRAINT TRIGGER fail_communication_payment AFTER INSERT ON audit_logs
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action = 'PAYMENT_RECEIVED')
        EXECUTE FUNCTION fail_communication_payment()`);
      const count = async () => (await q(`SELECT count(*)::int AS n FROM client_communications WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
      const before = await count();
      await assert.rejects(pay('F', 100));
      await run(collector().transport);
      assert.equal(await count(), before);
    } finally {
      await admin.query('DROP TRIGGER IF EXISTS fail_communication_payment ON audit_logs');
      await admin.query('DROP FUNCTION IF EXISTS fail_communication_payment()');
      admin.release();
    }
  });

  await t.test('09 plantillas: variables permitidas, sin HTML ni inyección, y un nombre hostil no se interpreta', async () => {
    const eventCode = 'PAYMENT_RECEIPT';
    await refused(setRule(eventCode, true, { bodyTemplate: 'Hola {{secreto}}' }), 422, 'COMMUNICATION_TEMPLATE_INVALID');
    await refused(setRule(eventCode, true, { bodyTemplate: '<script>alert(1)</script>' }), 422);
    await refused(setRule(eventCode, true, { subjectTemplate: 'Hola {{clientName' }), 422);
    const previewed = service.preview(owner({ params: { eventCode }, body: { subject: 'Recibo {{reference}}', body: 'Hola {{clientName}}' } }));
    assert.equal(previewed.subject, 'Recibo REC-2026-000123');
    assert.match(previewed.text!, /María Pérez/);
    await refused(service.saveRule(owner({ params: { eventCode }, body: { enabled: true, expectedVersion: 0 } })), 409, 'COMMUNICATION_RULE_STALE');
    await setRule(eventCode, true, { subjectTemplate: 'Recibo {{reference}}', bodyTemplate: 'Estimado {{clientName}}, pagaste {{amount}}.' });
    await q(`UPDATE clients SET first_name='<b>{{institutionName}}</b>' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, clients.get('F')]);
    const paymentId = await pay('F', 150);
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 1);
    assert.match(sent[0].subject, /^Recibo REC-/);
    assert.match(sent[0].text, /^Estimado <b>\{\{institutionName\}\}<\/b>/, 'una variable dentro de un dato no se expande');
    assert.equal(sent[0].html.includes('<b>{{'), false, 'en HTML va escapado');
    assert.ok((await items(paymentId))[0].status === 'ACCEPTED');
    await setRule(eventCode, true, { subjectTemplate: null, bodyTemplate: null });
  });

  await t.test('10 recordatorio: una vez por cuota y fecha, solo si sigue pendiente', async () => {
    await setRule('INSTALLMENT_REMINDER', true, { reminderDays: 3 });
    const { sent, transport } = collector();
    await pay('REMINDPAID', 1000);
    await run(transport);
    const reminders = sent.filter((message) => /vence/.test(message.subject));
    assert.deepEqual(reminders.map((message) => message.to), ['rita@cliente.test']);
    assert.match(reminders[0].text, /DOP 1,000\.00/);
    await run(transport);
    assert.equal(sent.filter((message) => /vence/.test(message.subject)).length, 1, 'no se repite en cada vuelta');
    await setRule('INSTALLMENT_REMINDER', false);
  });

  await t.test('11 envío manual: uno a la vez, con tope, auditado; cartera, empresa y RLS aislados', async () => {
    await setRule('PAYMENT_RECEIPT', false);
    const paymentId = await pay('G', 100);
    await run(collector().transport);
    assert.equal((await status(paymentId)).state, 'NONE');
    const racing = await Promise.allSettled([manual(paymentId), manual(paymentId)]);
    assert.deepEqual(racing.map((item) => item.status).sort(), ['fulfilled', 'rejected']);
    assert.equal((await q(`SELECT 1 FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 AND action='CLIENT_COMMUNICATION_RESEND_REQUESTED'`, [f.tenantId, paymentId])).rowCount, 1);
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 1);

    const outsider = ['payments.view', 'payments.create', 'portfolio.assigned'];
    await refused(status(paymentId, f.officerId, outsider), 404, 'RECEIPT_NOT_FOUND');
    await refused(manual(paymentId, f.officerId, outsider), 404, 'RECEIPT_NOT_FOUND');
    const foreign = withBranch(other, () => service.receiptEmailStatus(as(other.ownerId, ['*'], { params: { id: paymentId }, tenantId: other.tenantId, context: other.branchContext })));
    await refused(foreign, 404);
    const seen = await withTenant(other.tenantId, (c) => c.query(`SELECT count(*)::int AS n FROM client_communications`));
    assert.equal(seen.rows[0].n, 0, 'RLS: otra empresa no ve filas');

    for (let index = 1; index < service.MANUAL_SEND_LIMIT; index += 1) {
      await manual(paymentId);
      await run(transport);
    }
    await refused(manual(paymentId), 429, 'CLIENT_EMAIL_LIMIT');
    assert.equal(sent.length, service.MANUAL_SEND_LIMIT);
  });

  await t.test('12 historial: resumen real, filtros, reenvío, y el nombre solo con permiso de clientes', async () => {
    const page = await withBranch(f, () => service.history(owner({ query: { limit: '100' } })));
    assert.ok(page.summary.ACCEPTED >= 3 && page.summary.NO_RECIPIENT >= 1 && page.summary.FAILED >= 1);
    assert.ok(page.items.every((item: any) => !String(item.recipient ?? '').includes('cliente.test') || String(item.recipient).includes('***')));
    const filtered = await withBranch(f, () => service.history(owner({ query: { status: 'NO_RECIPIENT' } })));
    assert.ok(filtered.items.length >= 1 && filtered.items.every((item: any) => item.status === 'NO_RECIPIENT'));
    assert.ok(filtered.items[0].clientName);
    const hidden = await withBranch(f, () => service.history(as(f.officerId, ['notifications.manage'], { query: { limit: '10' } })));
    assert.ok(hidden.items.every((item: any) => item.clientName === null));
    const assigned = await withBranch(f, () => service.history(as(f.officerId, ['notifications.manage', 'portfolio.assigned'], { query: { limit: '100' } })));
    assert.ok(assigned.items.length < page.items.length);
    const failedItem = (await withBranch(f, () => service.history(owner({ query: { status: 'FAILED' } })))).items[0];
    await withBranch(f, () => service.resend(owner({ params: { id: failedItem.id } })));
    await refused(withBranch(f, () => service.resend(as(f.cashierId, ['notifications.manage', 'portfolio.assigned'], { params: { id: failedItem.id } }))), 404);
    await assert.rejects(q(`UPDATE client_communications SET status='PENDING' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, failedItem.id]), /CLIENT_COMMUNICATION_FINAL/);
  });

  await t.test('13 envío masivo: el tope por hora retiene, no pierde', async () => {
    await setRule('PAYMENT_RECEIPT', true);
    const paymentId = await pay('A', 50);
    await run(collector().transport);
    const seeded = randomUUID();
    await q(`INSERT INTO client_communications (tenant_id,event_code,dedup_key,entity_type,entity_id,status,accepted_at)
      SELECT $1,'ACCOUNT_DEPOSIT','tope:'||$2||':'||n,'account-deposit',gen_random_uuid(),'ACCEPTED',CURRENT_TIMESTAMP FROM generate_series(1,$3::int) n`,
    [f.tenantId, seeded, worker.HOURLY_SEND_LIMIT]);
    const held = await pay('B', 60);
    const { sent, transport } = collector();
    await run(transport);
    assert.equal(sent.length, 0);
    assert.equal((await items(held)).at(-1).status, 'PENDING', 'espera, no se descarta');
    assert.ok(paymentId);
  });
});
