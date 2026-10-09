import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import type { Request } from 'express';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/*
 * Reverso de asientos manuales con dos personas (SOD-02, 148): pedirlo no
 * toca la contabilidad; lo aprueba otra persona —y entonces se ejecuta el
 * reverso canónico— o lo rechaza. Nadie decide lo suyo, tampoco el
 * propietario ni quien combine permisos. Servicios y routers reales,
 * PostgreSQL real.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: reverso de asiento manual con dos personas', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const reversal = await import('../src/modules/accounting/accounting-manual-reversal.service.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');
  const accountingRepository = await import('../src/modules/accounting/accounting.repository.js');
  const { accountingRouter } = await import('../src/modules/accounting/accounting.routes.js');

  let f: CashFixture;
  let other: CashFixture;
  const combined = randomUUID();
  const third = randomUUID();
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Reverso' });
    other = await seedCashTenant(setup, { label: 'Ajena' });
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = ANY($1::uuid[])', [[f.tenantId, other.tenantId]]);
    const suffix = randomUUID().slice(0, 8);
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash)
       VALUES ($1, 'Contable combinada', $3, $4, 'integration-test'), ($2, 'Contable tercera', $5, $6, 'integration-test')`,
      [combined, third, `combined-${suffix}`, `combined-${suffix}@example.test`, `third-${suffix}`, `third-${suffix}@example.test`]
    );
    // Miembros de la empresa con un rol personalizado que combina preparar y
    // asentar: la separación es por persona, no por rol.
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    const roleId = randomUUID();
    await setup.query(
      `INSERT INTO roles (id, tenant_id, code, name, permissions, is_system, is_owner)
       VALUES ($1, $2, 'CONTABLE', 'Contable', ARRAY['accounting.view','accounting.journal.create','accounting.journal.post']::text[], false, false)`,
      [roleId, f.tenantId]
    );
    for (const userId of [combined, third]) {
      await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1, $2, 'CUSTOM', $3)`,
        [f.tenantId, userId, roleId]);
    }
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[
        f.ownerId, f.officerId, f.cashierId, other.ownerId, other.officerId, other.cashierId, combined, third
      ]]);
    } finally {
      cleanup.release();
    }
  });

  const as = (fixture: CashFixture, userId: string, body: unknown = {}, params: Record<string, string> = {},
    options: { role?: 'OWNER' | 'CUSTOM'; key?: string; query?: Record<string, unknown> } = {}) => {
    const request = fakeRequest(fixture, userId, {
      role: options.role ?? (userId === fixture.ownerId ? 'OWNER' : 'CUSTOM'),
      permissions: userId === fixture.ownerId ? ['*'] : ['accounting.view', 'accounting.journal.create', 'accounting.journal.post'],
      body, params
    }) as any;
    request.query = options.query ?? {};
    request.get = (name: string) => (name.toLowerCase() === 'idempotency-key' ? options.key : undefined);
    return request as Request;
  };
  const run = <T>(fixture: CashFixture, work: () => Promise<T>) => withBranch(fixture, work);
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const outcome = async (work: () => Promise<unknown>) => {
    try {
      return { ok: true as const, value: await work() as any };
    } catch (error) {
      // Un error de la base trae el código de negocio en el mensaje.
      const code = (error as any)?.code;
      return {
        ok: false as const,
        code: code && code !== 'P0001' ? code : String((error as Error)?.message),
        status: (error as any)?.status
      };
    }
  };
  const accountId = async (code: string) =>
    (await q('SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
  const today = async () =>
    (await q('SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1', [f.tenantId])).rows[0].d as string;

  /** Asiento manual asentado por el par habitual: lo prepara el propietario, lo asienta el oficial. */
  const postedEntry = async (amount = '500', accountingDate?: string) => {
    const draft = await run(f, async () => journal.createManualEntry(as(f, f.ownerId, {
      entryType: 'MANUAL', branchId: f.branchId, accountingDate: accountingDate ?? await today(),
      description: 'Gasto administrativo de prueba',
      lines: [
        { accountId: await accountId('5300'), debit: amount, credit: '0' },
        { accountId: await accountId('1101'), debit: '0', credit: amount }
      ]
    }, {}, { key: randomUUID() }))) as any;
    return await run(f, () => journal.postManualEntry(as(f, f.officerId, {}, { manualEntryId: draft.id }))) as any;
  };
  const request = (userId: string, manualEntryId: string, body: Record<string, unknown> = {}) =>
    outcome(() => run(f, () => reversal.requestManualReversal(as(f, userId,
      { reason: 'Gasto registrado dos veces', ...body }, { manualEntryId }))));
  const approve = (userId: string, requestId: string) =>
    outcome(() => run(f, () => reversal.approveManualReversal(as(f, userId, {}, { requestId }))));
  const reject = (userId: string, requestId: string) =>
    outcome(() => run(f, () => reversal.rejectManualReversal(as(f, userId, { reason: 'No procede el reverso' }, { requestId }))));
  const effects = async (entry: any) => {
    const row = (await q(
      `SELECT asiento.status AS journal_status, asiento.reversed_by_entry_id AS reversed_by,
              (SELECT count(*)::int FROM accounting_journal_entries r
                WHERE r.tenant_id = asiento.tenant_id AND r.reversal_of_entry_id = asiento.id) AS reversals,
              (SELECT count(*)::int FROM audit_logs a WHERE a.tenant_id = asiento.tenant_id
                 AND a.entity_id = $2 AND a.action = 'ACCOUNTING_MANUAL_REVERSAL_APPROVED') AS approvals
         FROM accounting_journal_entries asiento WHERE asiento.tenant_id = $1 AND asiento.id = $3`,
      [f.tenantId, entry.id, entry.journalEntryId]
    )).rows[0];
    return row as { journal_status: string; reversed_by: string | null; reversals: number; approvals: number };
  };

  await t.test('pedir no reversa; otra persona aprueba y se ejecuta el reverso canónico enlazado', async () => {
    const entry = await postedEntry();
    const asked = await request(f.officerId, entry.id);
    assert.ok(asked.ok, JSON.stringify(asked));
    assert.equal(asked.value.status, 'PENDING');
    assert.equal(asked.value.canDecide, false, 'quien pide no decide');
    assert.deepEqual(await effects(entry), { journal_status: 'POSTED', reversed_by: null, reversals: 0, approvals: 0 });
    const approved = await approve(f.ownerId, asked.value.id);
    assert.ok(approved.ok, JSON.stringify(approved));
    assert.equal(approved.value.status, 'APPROVED');
    assert.equal(approved.value.decidedByUserId, f.ownerId);
    const after = await effects(entry);
    assert.equal(after.journal_status, 'REVERSED');
    assert.equal(after.reversed_by, approved.value.reversalEntryId);
    assert.equal(after.reversals, 1);
    assert.equal(after.approvals, 1);
    const audit = (await q(
      `SELECT action, user_id, metadata FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2
          AND action LIKE 'ACCOUNTING_MANUAL_REVERSAL_%' ORDER BY created_at`, [f.tenantId, entry.id]
    )).rows;
    assert.deepEqual(audit.map((row) => [row.action, row.user_id]),
      [['ACCOUNTING_MANUAL_REVERSAL_REQUESTED', f.officerId], ['ACCOUNTING_MANUAL_REVERSAL_APPROVED', f.ownerId]]);
    assert.equal(audit[1].metadata.requestedByUserId, f.officerId);
    assert.equal(audit[1].metadata.reversalEntryId, approved.value.reversalEntryId);
    // Ya reversado: ni otra solicitud ni otra aprobación.
    assert.equal((await request(f.officerId, entry.id)).code, 'ACCOUNTING_ENTRY_ALREADY_REVERSED');
    assert.equal((await approve(third, asked.value.id)).code, 'ACCOUNTING_REVERSAL_REQUEST_DECIDED');
  });

  await t.test('nadie decide lo suyo: oficial, propietario ni roles combinados', async () => {
    for (const userId of [f.officerId, f.ownerId, combined]) {
      const entry = await postedEntry('120');
      const asked = await request(userId, entry.id);
      assert.ok(asked.ok, JSON.stringify(asked));
      const self = await approve(userId, asked.value.id);
      assert.deepEqual({ code: self.code, status: self.status }, { code: 'ACCOUNTING_REVERSAL_SELF_APPROVAL_FORBIDDEN', status: 403 });
      const selfReject = await reject(userId, asked.value.id);
      assert.equal(selfReject.code, 'ACCOUNTING_REVERSAL_SELF_APPROVAL_FORBIDDEN');
      assert.equal((await effects(entry)).reversals, 0);
    }
    // La base también lo impide aunque se salte el servicio.
    const entry = await postedEntry('130');
    const asked = await request(f.officerId, entry.id);
    await assert.rejects(q(
      `UPDATE accounting_manual_reversal_requests SET status='REJECTED', decided_by=requested_by,
          decided_at=CURRENT_TIMESTAMP, decision_reason='Autodecisión' WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, asked.ok ? asked.value.id : null]
    ), (error: any) => error.constraint === 'accounting_manual_reversal_two_people_148');
  });

  await t.test('rechazar no tiene efecto contable y la solicitud no se reabre', async () => {
    const entry = await postedEntry('210');
    const asked = await request(f.officerId, entry.id);
    const rejected = await reject(f.ownerId, (asked as any).value.id);
    assert.ok(rejected.ok, JSON.stringify(rejected));
    assert.equal(rejected.value.status, 'REJECTED');
    assert.deepEqual(await effects(entry), { journal_status: 'POSTED', reversed_by: null, reversals: 0, approvals: 0 });
    assert.equal((await approve(third, rejected.value.id)).code, 'ACCOUNTING_REVERSAL_REQUEST_DECIDED');
    await assert.rejects(q(`UPDATE accounting_manual_reversal_requests SET status='PENDING', decided_by=NULL,
        decided_at=NULL, decision_reason=NULL WHERE tenant_id=$1 AND id=$2`, [f.tenantId, rejected.value.id]),
    (error: any) => String(error.message).includes('ACCOUNTING_REVERSAL_REQUEST_IMMUTABLE'));
    await assert.rejects(q('DELETE FROM accounting_manual_reversal_requests WHERE tenant_id=$1 AND id=$2', [f.tenantId, rejected.value.id]),
      (error: any) => String(error.message).includes('ACCOUNTING_REVERSAL_REQUEST_IMMUTABLE'));
    // Tras el rechazo se puede volver a pedir.
    assert.ok((await request(f.officerId, entry.id)).ok);
  });

  await t.test('una solicitud pendiente por asiento, también si se piden a la vez', async () => {
    const entry = await postedEntry('310');
    const both = await Promise.all([request(f.officerId, entry.id), request(combined, entry.id)]);
    assert.deepEqual(both.map((item) => item.ok).sort(), [false, true]);
    assert.equal(both.find((item) => !item.ok)!.code, 'ACCOUNTING_REVERSAL_ALREADY_REQUESTED');
    assert.equal((await request(third, entry.id)).code, 'ACCOUNTING_REVERSAL_ALREADY_REQUESTED');
  });

  await t.test('dos aprobadores a la vez, o aprobar y rechazar a la vez: una sola decisión y un solo reverso', async () => {
    const entry = await postedEntry('410');
    const asked = await request(f.officerId, entry.id);
    const racing = await Promise.all([approve(f.ownerId, (asked as any).value.id), approve(third, (asked as any).value.id)]);
    assert.deepEqual(racing.map((item) => item.ok).sort(), [false, true]);
    assert.equal(racing.find((item) => !item.ok)!.code, 'ACCOUNTING_REVERSAL_REQUEST_DECIDED');
    const after = await effects(entry);
    assert.deepEqual({ reversals: after.reversals, approvals: after.approvals }, { reversals: 1, approvals: 1 });

    const second = await postedEntry('420');
    const askedAgain = await request(f.officerId, second.id);
    const mixed = await Promise.all([approve(f.ownerId, (askedAgain as any).value.id), reject(third, (askedAgain as any).value.id)]);
    assert.deepEqual(mixed.map((item) => item.ok).sort(), [false, true]);
    const final = (await q('SELECT status FROM accounting_manual_reversal_requests WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, (askedAgain as any).value.id])).rows[0].status;
    assert.equal((await effects(second)).reversals, final === 'APPROVED' ? 1 : 0);
  });

  await t.test('período cerrado: la aprobación no ejecuta nada y la solicitud sigue pendiente', async () => {
    const entry = await postedEntry('510', '2000-01-15');
    const asked = await request(f.officerId, entry.id, { accountingDate: '2000-01-20' });
    assert.ok(asked.ok, JSON.stringify(asked));
    const period = await withTenant(f.tenantId, (client) => accountingRepository.periodForDate(client, f.tenantId, '2000-01-15'));
    await run(f, () => accounting.closePeriod(as(f, f.ownerId, { reason: 'Cierre de enero de 2000' }, { periodId: period.id })));
    const blocked = await approve(f.ownerId, asked.value.id);
    assert.equal(blocked.ok, false);
    assert.match(String(blocked.code), /ACCOUNTING_PERIOD_CLOSED/);
    assert.equal((await q('SELECT status FROM accounting_manual_reversal_requests WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, asked.value.id])).rows[0].status, 'PENDING');
    assert.deepEqual(await effects(entry), { journal_status: 'POSTED', reversed_by: null, reversals: 0, approvals: 0 });
    // Rechazarla sigue siendo posible; reversar con fecha abierta, también (política existente).
    assert.ok((await reject(third, asked.value.id)).ok);
    const reopened = await request(f.officerId, entry.id);
    assert.ok((await approve(f.ownerId, (reopened as any).value.id)).ok);
  });

  await t.test('otra empresa no ve, aprueba ni rechaza solicitudes ajenas', async () => {
    const entry = await postedEntry('610');
    const asked = await request(f.officerId, entry.id);
    const foreign = (work: () => Promise<unknown>) => outcome(() => withBranch(other, work));
    const view = await foreign(() => reversal.manualReversalRequestDetail(as(other, other.ownerId, {}, { requestId: (asked as any).value.id })));
    assert.equal(view.code, 'ACCOUNTING_REVERSAL_REQUEST_NOT_FOUND');
    const decide = await foreign(() => reversal.approveManualReversal(as(other, other.officerId, {}, { requestId: (asked as any).value.id })));
    assert.equal(decide.code, 'ACCOUNTING_REVERSAL_REQUEST_NOT_FOUND');
    const askForeign = await foreign(() => reversal.requestManualReversal(as(other, other.officerId, { reason: 'Asiento ajeno' }, { manualEntryId: entry.id })));
    assert.equal(askForeign.code, 'ACCOUNTING_MANUAL_ENTRY_NOT_FOUND');
    const list = await foreign(() => reversal.listManualReversalRequests(as(other, other.ownerId, {}, {}, { query: {} })));
    assert.deepEqual(list.value, []);
    assert.equal((await effects(entry)).reversals, 0);
  });

  await t.test('HTTP: la ruta de reverso ya no ejecuta y decidir exige permiso', async () => {
    const entry = await postedEntry('710');
    const app = express();
    app.use(express.json());
    let identity: Record<string, unknown> = {};
    app.use((req, _res, next) => {
      Object.assign(req, { auth: identity, branchContext: f.branchContext });
      next();
    });
    app.use('/api', accountingRouter);
    app.use((error: any, _req: any, res: any, _next: any) => res.status(error?.status ?? 500).json({ code: error?.code }));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      assert.ok(address && typeof address !== 'string');
      const call = (method: string, path: string, body: unknown = {}) => withBranch(f, () => fetch(
        `http://127.0.0.1:${address.port}/api/accounting${path}`,
        { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) }
      ));
      identity = { userId: f.officerId, tenantId: f.tenantId, role: 'CUSTOM', permissions: ['accounting.view', 'accounting.journal.post'] };
      const asked = await call('POST', `/journal-entries/${entry.id}/reverse`, { reason: 'Solicitud por la ruta anterior' });
      assert.equal(asked.status, 201);
      const body = await asked.json() as any;
      assert.equal(body.status, 'PENDING');
      assert.equal((await effects(entry)).reversals, 0, 'la ruta anterior ya no reversa sola');
      identity = { userId: third, tenantId: f.tenantId, role: 'CUSTOM', permissions: ['accounting.view'] };
      assert.equal((await call('POST', `/manual-reversal-requests/${body.id}/approve`)).status, 403);
      assert.equal((await call('POST', `/manual-reversal-requests/${body.id}/reject`, { reason: 'Sin permiso' })).status, 403);
      assert.equal((await call('GET', '/manual-reversal-requests?status=PENDING')).status, 200);
      identity = { userId: third, tenantId: f.tenantId, role: 'CUSTOM', permissions: ['accounting.view', 'accounting.journal.post'] };
      const approved = await call('POST', `/manual-reversal-requests/${body.id}/approve`);
      assert.equal(approved.status, 200);
      assert.equal((await effects(entry)).reversals, 1);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
