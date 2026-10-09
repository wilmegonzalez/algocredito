import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

// Audit evidence only: actual services, SQL guards, transactions and rows.
// The synchronization trigger below lives exclusively in a disposable cluster.
test('PostgreSQL: cierres operativos, períodos y conciliación transversal', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const reversals = await import('../src/modules/accounting/accounting-manual-reversal.service.js');
  const repository = await import('../src/modules/accounting/accounting.repository.js');
  const annual = await import('../src/modules/accounting-close/accounting-close.service.js');
  const reporting = await import('../src/modules/financial-reporting/financial-reporting.service.js');
  const daily = await import('../src/modules/reconciliation/reconciliation.service.js');
  const cash = await import('../src/modules/cash/cash.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { currentTenantPolicy } = await import('../src/core/policies/tenant-policy.service.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) {
        await purgeTenant(client, f.tenantId);
        await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[f.ownerId, f.officerId, f.cashierId]]);
      }
    } finally { client.release(); await pool.end(); }
  });
  const fixture = async (label: string, physical = false) => {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label }); fixtures.push(f);
      await currentTenantPolicy(client, f.tenantId);
      await useCashRecognition(client, f.tenantId, f.ownerId);
      if (!physical) await client.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1', [f.tenantId]);
      return f;
    } finally { client.release(); }
  };
  const q = (f: CashFixture, sql: string, values: unknown[] = []) => withTenant(f.tenantId, c => c.query(sql, values));
  const req = (f: CashFixture, body: unknown = {}, params: Record<string, string> = {}, actor = f.ownerId,
    query: Record<string, unknown> = {}) => {
    const r = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
    r.query = query as Request['query'];
    r.get = (() => undefined) as Request['get'];
    return r;
  };
  const run = <T>(f: CashFixture, work: () => Promise<T>) => withBranch(f, work);
  const period = (f: CashFixture, date: string) => withTenant(f.tenantId, c => repository.periodForDate(c, f.tenantId, date));
  const account = async (f: CashFixture, code: string): Promise<string> =>
    (await q(f, 'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id;
  const draft = async (f: CashFixture, date: string, amount = '100.00') => {
    const r = req(f, { branchId: f.branchId, accountingDate: date, description: 'Expediente de cierre aislado',
      lines: [{ accountId: await account(f, '5300'), debit: amount }, { accountId: await account(f, '2320'), credit: amount }] });
    const key = randomUUID();
    r.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as unknown as Request['get'];
    return run(f, () => journal.createManualEntry(r));
  };
  const post = (f: CashFixture, id: string) => run(f, () => journal.postManualEntry(req(f, {}, { manualEntryId: id }, f.officerId)));
  const close = (f: CashFixture, id: string) => run(f, () => accounting.closePeriod(req(f, { reason: 'Cierre autorizado para prueba aislada' }, { periodId: id })));
  const reopen = (f: CashFixture, id: string) => run(f, () => accounting.reopenPeriod(req(f, { reason: 'Reapertura autorizada para prueba aislada' }, { periodId: id })));
  const pending = (f: CashFixture, id: string, date?: string) => run(f, () => reversals.requestManualReversal(req(f,
    { reason: 'Corregir duplicación documentada en prueba', ...(date ? { accountingDate: date } : {}) }, { manualEntryId: id }, f.officerId)));
  const approve = (f: CashFixture, id: string) => run(f, () => reversals.approveManualReversal(req(f, {}, { requestId: id })));
  const state = async (f: CashFixture, id: string) => (await q(f, 'SELECT status FROM accounting_periods WHERE id=$1', [id])).rows[0].status;
  const code = (error: unknown) => String((error as { code?: string })?.code) + ' ' + String((error as Error)?.message);
  const today = async (f: CashFixture) => (await q(f,
    'SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text d FROM organizations WHERE id=$1', [f.tenantId])).rows[0].d as string;
  const payableLoan = async (f: CashFixture, currency: 'DOP' | 'USD', amount = 100) => {
    const clientId = randomUUID(); const id = randomUUID();
    await q(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,'Prueba','Corte','8095550101',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    await q(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,annual_interest_rate,installment_count,
      frequency,disbursement_date,first_payment_date,planned_first_payment_date,total_interest,total_payable,status,
      created_by,currency,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,200,0,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+35,CURRENT_DATE+35,0,200,'ACTIVE',$5,$6,$7,'{}',$8,$8)`,
    [id, f.tenantId, clientId, `OCL-${id.slice(0, 24)}`, f.ownerId, currency, f.policyVersionId, f.branchId]);
    await q(f, `INSERT INTO installments (tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,
      total_amount,paid_amount,balance_after,status) VALUES ($1,$2,1,CURRENT_DATE+35,100,0,100,0,100,'PENDING'),
      ($1,$2,2,CURRENT_DATE+70,100,0,100,0,0,'PENDING')`, [f.tenantId, id]);
    if (amount !== 100) {
      await q(f, 'UPDATE loans SET principal=$2,total_payable=$2 WHERE id=$1', [id, amount * 2]);
      await q(f, 'UPDATE installments SET principal_amount=$2::numeric,total_amount=$2::numeric,balance_after=CASE WHEN installment_number=1 THEN $2::numeric ELSE 0 END WHERE loan_id=$1', [id, amount]);
    }
    return id;
  };
  const collect = async (f: CashFixture, loanId: string, amount = 100) => {
    const key = randomUUID(); const r = req(f, { loanId, amount, method: 'TRANSFER', paymentType: 'INSTALLMENT',
      collectorIsRecorder: true, reference: 'Prueba aislada de corte', idempotencyKey: key });
    r.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    Object.assign(r, { branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId } });
    let status = 200; let value: unknown; let error: unknown;
    await run(f, () => Promise.resolve(postPayments(r, { status(n: number) { status = n; return this; },
      json(body: unknown) { value = body; return this; } } as Response, e => { error = e; })));
    if (error) throw error;
    assert.ok([200, 201].includes(status), JSON.stringify({ status, value }));
    return value;
  };

  await t.test('C01: jornada vacía, retry y cierre histórico inmutable sin efectivo inventado', async () => {
    const f = await fixture('Cierre vacío', true);
    const session = await run(f, () => cash.openSession(req(f, { cashRegisterId: f.registerId, idempotencyKey: randomUUID() })));
    const r = req(f, { idempotencyKey: randomUUID(), declarations: [{ method: 'CASH', declaredAmount: 0, denominationLines: [] }] }, { sessionId: session.id });
    const [a, b] = await Promise.all([run(f, () => cash.submit(r)), run(f, () => cash.submit(r))]);
    assert.equal(a.id, b.id); assert.equal(a.expectedTotal, 0); assert.equal(a.declaredTotal, 0); assert.equal(a.differenceTotal, 0);
    assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='CASH_SESSION_OWNER_DIRECT_CLOSED'", [f.tenantId])).rows[0].n, 1);
    await assert.rejects(run(f, () => cash.reopen(req(f, { reason: 'No debe reabrir una jornada ya cerrada' }, { sessionId: session.id }))), e => code(e).includes('CASH_SESSION_REOPEN_INVALID'));
  });

  await t.test('C02: borrador pendiente no es asiento; cierre impide su posting, reapertura conserva transiciones', async () => {
    const f = await fixture('Borrador y período'); const d = await draft(f, '2001-01-15'); const p = await period(f, '2001-01-15');
    await close(f, p.id); assert.equal(await state(f, p.id), 'CLOSED');
    await assert.rejects(post(f, d.id), e => code(e).includes('ACCOUNTING_PERIOD_CLOSED'));
    assert.equal((await q(f, 'SELECT status FROM accounting_manual_entries WHERE id=$1', [d.id])).rows[0].status, 'DRAFT');
    assert.equal((await q(f, 'SELECT count(*)::int n FROM accounting_journal_entries WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
    await reopen(f, p.id); await post(f, d.id); await close(f, p.id);
    const transitions = await run(f, () => accounting.periodTransitions(req(f, {}, { periodId: p.id })));
    assert.ok(transitions.length >= 3); assert.equal(await state(f, p.id), 'CLOSED');
  });

  await t.test('C03: solicitud anterior al cierre se revalida; fecha cerrada mantiene PENDING sin efecto', async () => {
    const f = await fixture('Reverso pendiente'); const d = await draft(f, '2001-02-15'); const entry = await post(f, d.id);
    const r = await pending(f, d.id, '2001-02-20'); const p = await period(f, '2001-02-15'); await close(f, p.id);
    await assert.rejects(approve(f, String(r.id)), e => code(e).includes('ACCOUNTING_PERIOD_CLOSED'));
    assert.equal((await q(f, 'SELECT status FROM accounting_manual_reversal_requests WHERE id=$1', [r.id])).rows[0].status, 'PENDING');
    assert.equal((await q(f, 'SELECT status FROM accounting_journal_entries WHERE id=$1', [entry.journalEntryId])).rows[0].status, 'POSTED');
    assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNTING_MANUAL_REVERSAL_APPROVED'", [f.tenantId])).rows[0].n, 0);
    await reopen(f, p.id); await approve(f, String(r.id));
    assert.equal((await q(f, 'SELECT status FROM accounting_manual_reversal_requests WHERE id=$1', [r.id])).rows[0].status, 'APPROVED');
  });

  await t.test('C04: cierre y posting simultáneos preservan asiento completo o borrador sin efecto parcial', async () => {
    const f = await fixture('Posting y cierre'); const d = await draft(f, '2001-03-15'); const p = await period(f, '2001-03-15');
    const [closed, posted] = await Promise.allSettled([close(f, p.id), post(f, d.id)]);
    assert.equal(closed.status, 'fulfilled'); assert.equal(await state(f, p.id), 'CLOSED');
    if (posted.status === 'rejected') assert.match(code(posted.reason), /ACCOUNTING_PERIOD_CLOSED/);
    const row = (await q(f, 'SELECT status,journal_entry_id FROM accounting_manual_entries WHERE id=$1', [d.id])).rows[0];
    assert.equal(row.status, posted.status === 'fulfilled' ? 'POSTED' : 'DRAFT');
    assert.equal(Boolean(row.journal_entry_id), posted.status === 'fulfilled');
  });

  await t.test('C05: aprobación de reverso y cierre simultáneos no eluden período ni maker-checker', async () => {
    const f = await fixture('Reverso y cierre'); const d = await draft(f, '2001-04-15'); const entry = await post(f, d.id);
    const r = await pending(f, d.id, '2001-04-20'); const p = await period(f, '2001-04-15');
    const [closed, approved] = await Promise.allSettled([close(f, p.id), approve(f, String(r.id))]);
    assert.equal(closed.status, 'fulfilled'); assert.equal(await state(f, p.id), 'CLOSED');
    if (approved.status === 'rejected') assert.match(code(approved.reason), /ACCOUNTING_PERIOD_CLOSED/);
    const effects = (await q(f, `SELECT r.status, (SELECT count(*)::int FROM accounting_journal_entries j WHERE j.reversal_of_entry_id=$2) n
      FROM accounting_manual_reversal_requests r WHERE r.id=$1`, [r.id, entry.journalEntryId])).rows[0];
    assert.equal(effects.status, approved.status === 'fulfilled' ? 'APPROVED' : 'PENDING');
    assert.equal(effects.n, approved.status === 'fulfilled' ? 1 : 0);
  });

  await t.test('C06: cierre y reapertura concurrentes conservan transiciones y sin reapertura implícita', async () => {
    const f = await fixture('Reapertura concurrente'); const p = await period(f, '2001-05-15'); await close(f, p.id);
    const [closed, reopened] = await Promise.allSettled([close(f, p.id), reopen(f, p.id)]);
    assert.equal(reopened.status, 'fulfilled');
    if (closed.status === 'rejected') assert.match(code(closed.reason), /ACCOUNTING_PERIOD_ALREADY_CLOSED/);
    assert.equal(await state(f, p.id), closed.status === 'fulfilled' ? 'CLOSED' : 'REOPENED');
  });

  const readyAnnual = async (year: number) => {
    const f = await fixture('Cierre ejercicio'); const d = await draft(f, `${year}-01-15`); await post(f, d.id);
    await run(f, async () => annual.putYearEndSettings(req(f, { resultAccountId: await account(f, '3400'), retainedEarningsAccountId: await account(f, '3300') })));
    await run(f, () => annual.previewYearClose(req(f, {}, {}, f.ownerId, { fiscalYear: String(year) })));
    const p = await period(f, `${year}-01-15`); await close(f, p.id);
    const last = await period(f, `${year}-12-31`);
    await run(f, () => journal.softClosePeriod(req(f, { reason: 'Cierre blando para prueba de ejercicio' }, { periodId: last.id })));
    return f;
  };
  const yearClose = (f: CashFixture, year: number) => run(f, () => annual.closeFiscalYear(req(f, { fiscalYear: year, reason: 'Cierre de ejercicio probado en entorno aislado' })));

  await t.test('C07: dos cierres anuales y retry crean solo un cierre y dos asientos, resultado histórico conservado', async () => {
    const f = await readyAnnual(2002);
    const statement = () => run(f, () => reporting.getStatement(req(f, {}, { statement: 'INCOME_STATEMENT' }, f.ownerId, { from: '2002-01-01', to: '2002-12-31' })));
    const before = await statement(); const results = await Promise.allSettled([yearClose(f, 2002), yearClose(f, 2002)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.equal((await q(f, 'SELECT count(*)::int n FROM accounting_fiscal_year_closes WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 1);
    assert.equal((await q(f, "SELECT count(*)::int n FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type='accounting_year_close'", [f.tenantId])).rows[0].n, 2);
    const after = await statement();
    assert.ok('totals' in before && 'totals' in after);
    assert.deepEqual(after.totals, before.totals);
    await assert.rejects(yearClose(f, 2002), e => code(e).includes('ACCOUNTING_YEAR_CLOSE_BLOCKED'));
    assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNTING_FISCAL_YEAR_CLOSED'", [f.tenantId])).rows[0].n, 1);
  });

  await t.test('C08: cierre anual y su reverso concurrentes conservan un único cierre activo y compensadores', async () => {
    const f = await readyAnnual(2003); const original = await yearClose(f, 2003);
    const [closed, reversed] = await Promise.allSettled([yearClose(f, 2003), run(f, () => annual.reverseFiscalYearClose(req(f,
      { reason: 'Revisión de cierre autorizada para prueba' }, { id: original.id })))]);
    assert.equal(reversed.status, 'fulfilled');
    if (closed.status === 'rejected') assert.match(code(closed.reason), /ACCOUNTING_YEAR_CLOSE_BLOCKED/);
    const n = (await q(f, "SELECT count(*)::int n FROM accounting_fiscal_year_closes WHERE tenant_id=$1 AND status='CLOSED'", [f.tenantId])).rows[0].n;
    assert.equal(n, closed.status === 'fulfilled' ? 1 : 0);
    assert.equal((await q(f, 'SELECT count(*)::int n FROM accounting_journal_entries WHERE tenant_id=$1 AND reversal_of_entry_id=ANY($2::uuid[])',
      [f.tenantId, [original.closingEntryId, original.transferEntryId]])).rows[0].n, 2);
  });

  await t.test('C09: fallo de auditoría en cierre anual revierte cierre, eventos y asientos íntegramente', async () => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1', 'DDL de inyección solo autorizado en cluster desechable');
    const f = await readyAnnual(2004); const admin = await pool.connect();
    const suffix = randomUUID().replaceAll('-', ''); const fn = `audit_failure_${suffix}`;
    const counts = async () => (await q(f, `SELECT
      (SELECT count(*)::int FROM accounting_fiscal_year_closes WHERE tenant_id=$1) closes,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1) events,
      (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1) journals,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) audits`, [f.tenantId])).rows[0];
    const before = await counts();
    try {
      await admin.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid AND NEW.action='ACCOUNTING_FISCAL_YEAR_CLOSED' THEN RAISE EXCEPTION 'TEST_INJECTED_AUDIT_FAILURE'; END IF; RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      await assert.rejects(yearClose(f, 2004), e => code(e).includes('TEST_INJECTED_AUDIT_FAILURE'));
      assert.deepEqual(await counts(), before);
    } finally { await admin.query(`DROP TRIGGER IF EXISTS ${fn} ON audit_logs`); await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`); admin.release(); }
    await yearClose(f, 2004);
  });

  await t.test('C10: día operativo reabre con motivo y auditoría; un segundo cierre secuencial se rechaza', async () => {
    const f = await fixture('Corte diario'); const date = '2001-06-15';
    const r = req(f, { operationalDate: date }); await run(f, () => daily.closeDay(r));
    await assert.rejects(run(f, () => daily.closeDay(r)), e => code(e).includes('OPERATIONAL_DAY_ALREADY_CLOSED'));
    await run(f, () => daily.reopenDay(req(f, { operationalDate: date, reason: 'Corrección administrativa autorizada del corte' })));
    await run(f, () => daily.closeDay(r));
    assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='OPERATIONAL_DAY_CLOSED'", [f.tenantId])).rows[0].n, 2);
    assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='OPERATIONAL_DAY_REOPENED'", [f.tenantId])).rows[0].n, 1);
  });

  await t.test('C11: dos primeros cierres diarios concurrentes deben producir una sola auditoría de éxito', async () => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1', 'Sin instrumentación en bases reales');
    const f = await fixture('Carrera de corte'); const admin = await pool.connect();
    const suffix = randomUUID().replaceAll('-', ''); const fn = `close_gate_${suffix}`;
    const gate = Math.floor(Math.random() * 1_000_000); const namespace = 987987; let locked = false;
    let results: PromiseSettledResult<unknown>[] = [];
    try {
      await admin.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid THEN PERFORM pg_advisory_xact_lock(${namespace},${gate}); END IF; RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON operational_day_closures FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      await admin.query('SELECT pg_advisory_lock($1,$2)', [namespace, gate]); locked = true;
      const pendingResults = Promise.allSettled([
        run(f, () => daily.closeDay(req(f, { operationalDate: '2001-07-15', notes: 'Primer cierre concurrente' }))),
        run(f, () => daily.closeDay(req(f, { operationalDate: '2001-07-15', notes: 'Segundo cierre concurrente' })))
      ]);
      const deadline = Date.now() + 3000; let waiters = 0;
      while (Date.now() < deadline) {
        waiters = (await admin.query(`SELECT count(*)::int n FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
          WHERE l.locktype='advisory' AND NOT l.granted AND
          ((l.classid=$1 AND l.objid=$2) OR a.query LIKE 'SELECT operational_day_lock_149(%')`, [namespace, gate])).rows[0].n;
        if (waiters === 2) break;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      await admin.query('SELECT pg_advisory_unlock($1,$2)', [namespace, gate]); locked = false;
      results = await pendingResults; assert.equal(waiters, 2, 'Ambas solicitudes están en vuelo antes de confirmar la primera');
    } finally {
      if (locked) await admin.query('SELECT pg_advisory_unlock($1,$2)', [namespace, gate]);
      await admin.query(`DROP TRIGGER IF EXISTS ${fn} ON operational_day_closures`); await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`); admin.release();
    }
    const successes = results.filter(r => r.status === 'fulfilled').length;
    const audits = (await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='OPERATIONAL_DAY_CLOSED'", [f.tenantId])).rows[0].n;
    t.diagnostic(`operational-day: successful calls=${successes}, success audit events=${audits}`);
    assert.equal(successes, 1, 'Solo un primer cierre puede confirmar la transición; el segundo debe rechazar o reproducir sin nuevo efecto');
    assert.equal(audits, 1, 'No sobrescribir un cierre ya confirmado ni duplicar su auditoría');
    const rejected = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    assert.equal(rejected.reason.code, 'OPERATIONAL_DAY_ALREADY_CLOSED');
    assert.equal(rejected.reason.status, 409);
    const winnerIndex = results.findIndex(r => r.status === 'fulfilled');
    const saved = (await q(f, 'SELECT closing_notes FROM operational_day_closures WHERE tenant_id=$1', [f.tenantId])).rows[0];
    assert.equal(saved.closing_notes, winnerIndex === 0 ? 'Primer cierre concurrente' : 'Segundo cierre concurrente');
  });

  await t.test('C12: corte diario y cobro en vuelo no pueden confirmar una foto que omite el pago', async () => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
    const f = await fixture('Cobro y corte diario'); const id = await payableLoan(f, 'DOP');
    const date = await today(f); const admin = await pool.connect();
    const suffix = randomUUID().replaceAll('-', ''); const fn = `zz_payment_gate_${suffix}`;
    const gate = Math.floor(Math.random() * 1_000_000); let locked = false;
    let payment: PromiseSettledResult<unknown>[] = [];
    try {
      await admin.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid THEN PERFORM pg_advisory_xact_lock(987988,${gate}); END IF; RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      await admin.query('SELECT pg_advisory_lock(987988,$1)', [gate]); locked = true;
      const inFlight = Promise.allSettled([collect(f, id)]);
      const deadline = Date.now() + 3000; let waiters = 0;
      while (Date.now() < deadline) {
        waiters = (await admin.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND classid=987988 AND objid=$1 AND NOT granted", [gate])).rows[0].n;
        if (waiters === 1) break;
        await new Promise(resolve => setTimeout(resolve, 15));
      }
      assert.equal(waiters, 1, 'El pago ya pasó su guarda de fecha y todavía no persistió');
      const closing = run(f, () => daily.closeDay(req(f, { operationalDate: date })));
      // El escritor permanece bloqueado por la barrera de prueba. El cierre
      // correcto espera su commit; el código anterior confirmaba una foto vacía.
      let closedBeforePayment = false;
      void closing.then(() => { closedBeforePayment = true; });
      await new Promise(resolve => setTimeout(resolve, 40));
      const closedWhilePaymentBlocked = closedBeforePayment;
      await admin.query('SELECT pg_advisory_unlock(987988,$1)', [gate]); locked = false;
      payment = await inFlight;
      await closing;
      t.diagnostic(`cutoff completed before in-flight payment=${closedWhilePaymentBlocked}`);
      assert.equal(closedWhilePaymentBlocked, false);
    } finally {
      if (locked) await admin.query('SELECT pg_advisory_unlock(987988,$1)', [gate]);
      await admin.query(`DROP TRIGGER IF EXISTS ${fn} ON payments`); await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`); admin.release();
    }
    const snapshot = (await q(f, 'SELECT summary FROM operational_day_closures WHERE tenant_id=$1 AND operational_date=$2', [f.tenantId, date])).rows[0].summary;
    const saved = (await q(f, 'SELECT count(*)::int n FROM payments WHERE tenant_id=$1 AND operational_date=$2', [f.tenantId, date])).rows[0].n;
    t.diagnostic(`daily cutoff: payment=${payment[0].status}, stored payments=${saved}, closed snapshot payments=${snapshot.confirmedPayments}`);
    assert.equal(payment[0].status, 'fulfilled');
    assert.equal(saved, 1);
    assert.equal(snapshot.confirmedPayments, saved, 'Un pago aceptado no puede quedar fuera de la foto de su fecha cerrada');
    assert.deepEqual(snapshot.collectedAmounts, [{ currency: 'DOP', amount: '100.00', payments: 1 }]);
  });

  await t.test('C13: resumen diario no presenta DOP100 más USD100 como un único importe 200', async () => {
    const f = await fixture('Corte multimoneda'); const a = await payableLoan(f, 'DOP'); const b = await payableLoan(f, 'USD');
    await collect(f, a); await collect(f, b);
    const date = await today(f);
    const report = await run(f, () => daily.dayStatus(req(f, {}, {}, f.ownerId, { operationalDate: date })));
    const amounts = (await q(f, 'SELECT currency,sum(amount)::text total FROM payments WHERE tenant_id=$1 AND status=\'CONFIRMED\' GROUP BY currency ORDER BY currency', [f.tenantId])).rows;
    assert.deepEqual(amounts, [{ currency: 'DOP', total: '100.00' }, { currency: 'USD', total: '100.00' }]);
    t.diagnostic(`daily summary collectedAmount=${report.activity.collectedAmount}, currencies=${amounts.map(r => r.currency).join(',')}`);
    assert.equal(report.activity.collectedAmount, null, 'El campo escalar antiguo no puede representar un total multimoneda');
    assert.equal(report.activity.collectedCurrency, null);
    assert.deepEqual(report.activity.collectedAmounts, [
      { currency: 'DOP', amount: '100.00', payments: 1 }, { currency: 'USD', amount: '100.00', payments: 1 }
    ]);
  });
  await t.test('C14: corte tenant no debe confirmar foto parcial de una sucursal seleccionada', async () => {
    const f = await fixture('Corte consolidado');
    const loan = await payableLoan(f, 'DOP'); await collect(f, loan);
    const other = randomUUID();
    await q(f, 'INSERT INTO branches(id,tenant_id,name,code,timezone) VALUES($1,$2,$3,$4,$5)',
      [other, f.tenantId, 'Sucursal seleccionada sin cobros', 'OCL2', 'America/Santo_Domingo']);
    const restricted = { ...f.branchContext, mode: 'BRANCH' as const, branchId: other,
      allowedBranchIds: [f.branchId, other], canViewAll: true };
    const r = req(f, { operationalDate: await today(f), acknowledgePending: true });
    Object.assign(r, { branchContext: restricted });
    const closure = await runWithBranchContext(restricted, () => daily.closeDay(r));
    const summary = (await q(f, 'SELECT summary FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0].summary;
    t.diagnostic(`tenant cutoff with selected branch: stored=1, snapshot=${summary.confirmedPayments}`);
    assert.equal(summary.confirmedPayments, 1, 'Un corte de toda la empresa no puede omitir el cobro de otra sucursal autorizada');
  });

  const extraBranch = async (f: CashFixture, label: string): Promise<CashFixture> => {
    const branchId = randomUUID();
    await q(f, 'INSERT INTO branches(id,tenant_id,name,code,timezone) VALUES($1,$2,$3,$4,$5)',
      [branchId, f.tenantId, label, branchId.slice(0, 8).toUpperCase(), 'America/Santo_Domingo']);
    return { ...f, branchId, branchContext: { ...f.branchContext,
      allowedBranchIds: [...f.branchContext.allowedBranchIds, branchId] } };
  };
  const selected = (f: CashFixture, all = true) => ({ ...f.branchContext,
    mode: 'BRANCH' as const, branchId: f.branchId, canViewAll: all });
  const selectedRequest = (f: CashFixture, body: unknown = {}, permissions = ['*'], all = true) => {
    const r = req(f, body);
    Object.assign(r, { branchContext: selected(f, all) });
    Object.assign(authFor(r), { permissions });
    return r;
  };
  const authFor = (r: Request) => (r as Request & { auth: { role: string; permissions: string[] } }).auth;
  const inSelected = <T>(f: CashFixture, work: () => Promise<T>, all = true) => runWithBranchContext(selected(f, all), work);

  await t.test('C15: A100+B200+C300=600 con cualquier selección; tenant B900 aislado; reapertura y snapshot histórico', async () => {
    const a = await fixture('Empresa A'), b = await extraBranch(a, 'Sucursal B'), c = await extraBranch(a, 'Sucursal C');
    const foreign = await fixture('Empresa ajena');
    for (const [f, amount] of [[a, 100], [b, 200], [c, 300], [foreign, 900]] as const) {
      await collect(f, await payableLoan(f, 'DOP', amount), amount);
    }
    const date = await today(a);
    for (const f of [a, b, c]) {
      const preview = await inSelected(f, () => daily.dayStatus(selectedRequest(f)));
      assert.equal(preview.activity.confirmedPayments, 3);
      assert.deepEqual(preview.activity.collectedAmounts, [{ currency: 'DOP', amount: '600.00', payments: 3 }]);
      assert.deepEqual(preview.capabilities, { canClose: true, canReopen: true });
      // Restaurar la selección original: otras consultas siguen viendo una sucursal.
      const own = await inSelected(f, () => q(f, 'SELECT sum(amount)::text total FROM payments WHERE tenant_id=$1', [a.tenantId]));
      assert.equal(Number(own.rows[0].total), f === a ? 100 : f === b ? 200 : 300);
    }
    const closure = await inSelected(c, () => daily.closeDay(selectedRequest(c, { operationalDate: date })));
    const summary = (await q(a, 'SELECT summary FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0].summary;
    assert.equal(Number(summary.collectedAmount), 600);
    await assert.rejects(inSelected(b, () => daily.closeDay(selectedRequest(b, { operationalDate: date }))), e => code(e).includes('OPERATIONAL_DAY_ALREADY_CLOSED'));
    const foreignR = req(foreign, { operationalDate: date, reason: 'No puede reabrir una fecha de otra empresa' });
    await assert.rejects(run(foreign, () => daily.reopenDay(foreignR)), e => code(e).includes('OPERATIONAL_DAY_NOT_CLOSED'));
    await inSelected(b, () => daily.reopenDay(selectedRequest(b, { operationalDate: date, reason: 'Revisión empresarial autorizada del corte' })));
    const history = await inSelected(a, () => daily.dayHistory(Object.assign(selectedRequest(a), { query: { limit: 10 } })));
    assert.deepEqual(history[0].summary, summary);
    assert.equal(history[0].status, 'REOPENED');
    await inSelected(a, () => daily.closeDay(selectedRequest(a, { operationalDate: date })));
    const audits = (await q(a, "SELECT action,count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action IN ('OPERATIONAL_DAY_CLOSED','OPERATIONAL_DAY_REOPENED') GROUP BY action ORDER BY action", [a.tenantId])).rows;
    assert.deepEqual(audits, [{ action: 'OPERATIONAL_DAY_CLOSED', n: 2 }, { action: 'OPERATIONAL_DAY_REOPENED', n: 1 }]);
    await assert.rejects(collect(b, await payableLoan(b, 'DOP')), e => code(e).includes('cerrada') || code(e).includes('OPERATIONAL_DAY_CLOSED'));
    assert.equal((await q(a, 'SELECT count(*)::int n FROM payments WHERE tenant_id=$1', [a.tenantId])).rows[0].n, 3);
  });

  await t.test('C16: monedas consolidadas DOP300/USD50; pendientes de otra sucursal conservan el acknowledge explícito', async () => {
    const a = await fixture('Monedas entre sucursales', true), b = await extraBranch(a, 'Otra sucursal');
    await collect(a, await payableLoan(a, 'DOP'), 100);
    await collect(b, await payableLoan(b, 'DOP', 200), 200);
    await collect(b, await payableLoan(b, 'USD', 50), 50);
    await run(a, () => cash.openSession(req(a, { cashRegisterId: a.registerId, idempotencyKey: randomUUID() })));
    await q(a, `INSERT INTO financial_reconciliation_findings(tenant_id,branch_id,finding_type,severity,operational_date,fingerprint)
      VALUES($1,$2,'PAYMENT_WITHOUT_RECEIPT','CRITICAL',$3,$4)`, [a.tenantId, a.branchId, await today(a), randomUUID()]);
    const preview = await inSelected(b, () => daily.dayStatus(selectedRequest(b)));
    assert.deepEqual(preview.activity.collectedAmounts, [{ currency: 'DOP', amount: '300.00', payments: 2 }, { currency: 'USD', amount: '50.00', payments: 1 }]);
    assert.equal(preview.activity.collectedAmount, null); assert.equal(preview.activity.collectedCurrency, null);
    assert.equal(preview.activity.openCashSessions, 1); assert.equal(preview.activity.criticalFindings, 1);
    assert.ok(preview.blockers.some(x => x.code === 'OPEN_CASH_SESSIONS'));
    assert.ok(preview.blockers.some(x => x.code === 'CRITICAL_FINDINGS'));
    const body = { operationalDate: await today(a) };
    await assert.rejects(inSelected(b, () => daily.closeDay(selectedRequest(b, body))), e => code(e).includes('OPERATIONAL_DAY_HAS_PENDING_WORK'));
    assert.equal((await q(a, 'SELECT count(*)::int n FROM operational_day_closures WHERE tenant_id=$1', [a.tenantId])).rows[0].n, 0);
    const closure = await inSelected(b, () => daily.closeDay(selectedRequest(b, { ...body, acknowledgePending: true })));
    const summary = (await q(a, 'SELECT summary FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0].summary;
    assert.deepEqual(summary.collectedAmounts, preview.activity.collectedAmounts);
    assert.deepEqual(closure.blockers, preview.blockers);
  });

  await t.test('C17: HTTP real OWNER/ADMIN/CUSTOM: permiso y alcance independientes; 403/404/409 sin efectos', async () => {
    const f = await fixture('Autorización empresarial'); const date = await today(f);
    const { reconciliationRouter } = await import('../src/modules/reconciliation/reconciliation.routes.js');
    const { errorHandler } = await import('../src/core/http/error.middleware.js');
    let permissions: string[] = [], all = false, role = 'CUSTOM';
    const app = express(); app.use(express.json());
    app.use((request, _response, next) => {
      const actor = selectedRequest(f, {}, permissions, all);
      authFor(actor).role = role;
      Object.assign(request, { auth: authFor(actor), branchContext: selected(f, all) });
      runWithBranchContext(selected(f, all), () => next());
    });
    app.use('/api', reconciliationRouter); app.use(errorHandler);
    const server = app.listen(0, '127.0.0.1'); await new Promise<void>(r => server.once('listening', r));
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const http = async (path: string, body?: unknown) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/operational-day${path}`, { method: body ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, body: await response.json() };
      };
      for (const testRole of ['OWNER', 'ADMIN', 'CUSTOM']) {
        role = testRole;
        permissions = ['reconciliation.view', 'branches.view-all']; all = true;
        const preview = await http(''); assert.equal(preview.status, 200);
        assert.deepEqual(preview.body.capabilities, { canClose: false, canReopen: false });
        assert.equal((await http('/close', { operationalDate: date })).status, 403);
        assert.equal((await http('/reopen', { operationalDate: date, reason: 'No hay permiso de reapertura empresarial' })).status, 403);
        permissions = ['reconciliation.view', 'operational-day.close', 'operational-day.reopen']; all = false;
        for (const path of ['', '/history']) assert.equal((await http(path)).status, 403);
        for (const path of ['/close', '/reopen']) {
          const denied = await http(path, { operationalDate: date, ...(path === '/reopen' ? { reason: 'Alcance limitado no autoriza el cierre' } : {}) });
          assert.equal(denied.status, 403); assert.equal(denied.body.code, 'OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED');
        }
      }
      assert.equal((await q(f, 'SELECT count(*)::int n FROM operational_day_closures WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
      assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'OPERATIONAL_DAY_%'", [f.tenantId])).rows[0].n, 0);
      permissions = ['reconciliation.view', 'branches.view-all', 'operational-day.close', 'operational-day.reopen']; all = true;
      assert.equal((await http('/reopen', { operationalDate: date, reason: 'Día inexistente en esta empresa' })).status, 404);
      for (const testRole of ['ADMIN', 'CUSTOM', 'OWNER']) {
        role = testRole;
        assert.equal((await http('/close', { operationalDate: date })).status, 201);
        assert.equal((await http('/close', { operationalDate: date })).status, 409);
        assert.equal((await http('/reopen', { operationalDate: date, reason: 'Reapertura empresarial con permiso efectivo' })).status, 200);
        assert.equal((await http('/reopen', { operationalDate: date, reason: 'No hay una segunda reapertura implícita' })).status, 409);
      }
      const audits = (await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'OPERATIONAL_DAY_%'", [f.tenantId])).rows[0].n;
      assert.equal(audits, 6);
    } finally { await new Promise<void>(r => server.close(() => r())); }
  });

  await t.test('C18: error de auditoría revierte cierre y reapertura; no altera historia', async () => {
    const f = await fixture('Rollback empresarial'); const date = await today(f);
    const admin = await pool.connect(); const fn = `zz_ocl04_audit_${randomUUID().replaceAll('-', '')}`;
    try {
      await admin.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid AND NEW.action IN ('OPERATIONAL_DAY_CLOSED','OPERATIONAL_DAY_REOPENED')
        THEN RAISE EXCEPTION 'isolated OCL04 audit failure'; END IF; RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      await assert.rejects(inSelected(f, () => daily.closeDay(selectedRequest(f, { operationalDate: date }))), /isolated OCL04 audit failure/);
      assert.equal((await q(f, 'SELECT count(*)::int n FROM operational_day_closures WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
      await admin.query(`ALTER TABLE audit_logs DISABLE TRIGGER ${fn}`);
      const closure = await inSelected(f, () => daily.closeDay(selectedRequest(f, { operationalDate: date })));
      const savedSummary = (await q(f, 'SELECT summary FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0].summary;
      await admin.query(`ALTER TABLE audit_logs ENABLE TRIGGER ${fn}`);
      await assert.rejects(inSelected(f, () => daily.reopenDay(selectedRequest(f, { operationalDate: date, reason: 'Reapertura con fallo de auditoría aislado' }))), /isolated OCL04 audit failure/);
      const current = (await q(f, 'SELECT status,summary,reopened_at FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0];
      assert.equal(current.status, 'CLOSED'); assert.equal(current.reopened_at, null); assert.deepEqual(current.summary, savedSummary);
      assert.equal((await q(f, "SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='OPERATIONAL_DAY_REOPENED'", [f.tenantId])).rows[0].n, 0);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${fn} ON audit_logs`); await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`); admin.release();
    }
  });

  await t.test('C19: dos escritores en sucursales distintas preceden al corte global y ningún escritor posterior entra', async () => {
    const a = await fixture('Escritores empresariales'), b = await extraBranch(a, 'Sucursal escritora B');
    const c = await extraBranch(a, 'Sucursal del cierre');
    const loanA = await payableLoan(a, 'DOP'), loanB = await payableLoan(b, 'DOP');
    const late = await payableLoan(b, 'DOP'); const date = await today(a);
    const admin = await pool.connect(); const fn = `zz_ocl04_gate_${randomUUID().replaceAll('-', '')}`;
    const gate = Math.floor(Math.random() * 1_000_000); let locked = false;
    try {
      await admin.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${a.tenantId}'::uuid THEN PERFORM pg_advisory_xact_lock_shared(987989,${gate}); END IF;
        RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${fn} BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
      await admin.query('SELECT pg_advisory_lock(987989,$1)', [gate]); locked = true;
      const writers = Promise.allSettled([collect(a, loanA), collect(b, loanB)]);
      const deadline = Date.now() + 4000; let waiting = 0;
      while (Date.now() < deadline) {
        waiting = (await admin.query("SELECT count(*)::int n FROM pg_locks WHERE locktype='advisory' AND classid=987989 AND objid=$1 AND NOT granted", [gate])).rows[0].n;
        if (waiting === 2) break;
        await new Promise(r => setTimeout(r, 10));
      }
      assert.equal(waiting, 2, 'Ambos pagos pasaron la guarda y sostienen el cerrojo compartido');
      const closing = inSelected(c, () => daily.closeDay(selectedRequest(c, { operationalDate: date })));
      let completed = false; void closing.then(() => { completed = true; });
      await new Promise(r => setTimeout(r, 40)); assert.equal(completed, false);
      await admin.query('SELECT pg_advisory_unlock(987989,$1)', [gate]); locked = false;
      const result = await writers; assert.ok(result.every(x => x.status === 'fulfilled'));
      const closure = await closing;
      const summary = (await q(a, 'SELECT summary FROM operational_day_closures WHERE id=$1', [closure.id])).rows[0].summary;
      assert.equal(summary.confirmedPayments, 2);
      assert.deepEqual(summary.collectedAmounts, [{ currency: 'DOP', amount: '200.00', payments: 2 }]);
      await assert.rejects(collect(b, late), e => code(e).includes('cerrada') || code(e).includes('OPERATIONAL_DAY_CLOSED'));
      assert.equal((await q(a, 'SELECT count(*)::int n FROM payments WHERE tenant_id=$1', [a.tenantId])).rows[0].n, 2);
    } finally {
      if (locked) await admin.query('SELECT pg_advisory_unlock(987989,$1)', [gate]);
      await admin.query(`DROP TRIGGER IF EXISTS ${fn} ON payments`); await admin.query(`DROP FUNCTION IF EXISTS ${fn}()`); admin.release();
    }
  });
});
