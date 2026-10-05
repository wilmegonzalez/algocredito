import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { seedCashTenant, fakeRequest, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

test('PostgreSQL: P0-3 idempotencia semántica y libros por moneda',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
    const { pool, withTenant } = await import('../src/core/database/database.js');
    const journal = await import('../src/modules/accounting/accounting-journal.service.js');
    const accounting = await import('../src/modules/accounting/accounting.service.js');
    const operations = await import('../src/modules/accounting/operational-accounting.service.js');
    let f: CashFixture;
    const setup = await pool.connect();
    try {
      await assertSchemaIncludes(setup, 145);
      f = await seedCashTenant(setup, { label: 'Contabilidad P0-3' });
    } finally { setup.release(); }
    t.after(async () => {
      const cleanup = await pool.connect();
      try {
        await purgeTenant(cleanup, f.tenantId);
        await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[f.ownerId, f.officerId, f.cashierId]]);
      } finally { cleanup.release(); await pool.end(); }
    });
    const q = (sql: string, values: unknown[] = []) => withTenant(f.tenantId, c => c.query(sql, values));
    const req = (body: unknown = {}, query: Record<string, unknown> = {}, key?: string,
      actor = f.ownerId, params: Record<string, string> = {}) => {
      const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
      value.query = query as Request['query'];
      value.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
      return value;
    };
    const call = <T>(action: () => Promise<T>) => withBranch(f, action);
    const account = async (code: string) => (await q(
      'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
    const date = (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d
      FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
    const yesterday = (await q('SELECT ($1::date-1)::text AS d', [date])).rows[0].d as string;
    const expenseAccountId = await account('5300');
    const payableAccountId = await account('2100');
    const cashAccountId = await account('1101');
    const body = { branchId: f.branchId, accountingDate: date, description: 'Registro P0-3',
      lines: [{ accountId: expenseAccountId, debit: '0.10' }, { accountId: cashAccountId, credit: '0.10' }] };

    await t.test('misma clave y contenido normalizado reutilizan el borrador; contenido distinto devuelve 409', async () => {
      const key = randomUUID();
      const first = await call(() => journal.createManualEntry(req(body, {}, key)));
      const replay = await call(() => journal.createManualEntry(req({ ...body,
        lines: [{ accountId: expenseAccountId, debit: '0.1', credit: '0' },
          { accountId: cashAccountId, debit: '0', credit: '0.10' }] }, {}, key)));
      assert.equal(replay.id, first.id);
      assert.equal(replay.idempotentReplay, true);
      for (const changed of [
        { ...body, description: 'Otro registro' },
        { ...body, lines: [{ accountId: expenseAccountId, debit: '0.20' }, { accountId: cashAccountId, credit: '0.20' }] },
        { ...body, accountingDate: yesterday },
        { ...body, lines: [{ accountId: expenseAccountId, debit: '0.10', description: 'Otro concepto' }, body.lines[1]] }
      ]) {
        await assert.rejects(call(() => journal.createManualEntry(req(changed, {}, key))),
          (error: { status?: number; code?: string }) => error.status === 409 && error.code === 'IDEMPOTENCY_CONFLICT');
      }
      assert.equal((await q('SELECT count(*)::int AS n FROM accounting_manual_entries WHERE tenant_id=$1 AND idempotency_key=$2',
        [f.tenantId, key])).rows[0].n, 1);
      assert.equal((await q(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
        AND action='ACCOUNTING_MANUAL_ENTRY_DRAFTED' AND entity_id=$2`, [f.tenantId, first.id])).rows[0].n, 1);
    });

    await t.test('reintentos concurrentes iguales crean un documento; clave concurrente incompatible no obtiene éxito', async () => {
      const key = randomUUID();
      const drafts = await Promise.all(Array.from({ length: 6 }, () => call(() => journal.createManualEntry(req(body, {}, key)))));
      assert.equal(new Set(drafts.map(item => item.id)).size, 1);
      const otherKey = randomUUID();
      const results = await Promise.allSettled([
        call(() => journal.createManualEntry(req(body, {}, otherKey))),
        call(() => journal.createManualEntry(req({ ...body, description: 'Otro hecho concurrente' }, {}, otherKey)))
      ]);
      assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
      assert.equal((results.find(item => item.status === 'rejected') as PromiseRejectedResult).reason.code, 'IDEMPOTENCY_CONFLICT');
    });

    await t.test('dos reversos concurrentes conservan un único compensador, original e historial', async () => {
      const draft = await call(() => journal.createManualEntry(req(body, {}, randomUUID())));
      const posted = await call(() => journal.postManualEntry(req({}, {}, undefined, f.officerId, { manualEntryId: draft.id })));
      const reverse = () => call(() => journal.reverseManualEntry(req({ reason: 'Corrección concurrente P0-3' }, {},
        undefined, f.officerId, { manualEntryId: draft.id })));
      await Promise.allSettled([reverse(), reverse()]);
      const original = (await q('SELECT status,reversed_by_entry_id FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$2',
        [f.tenantId, posted.journalEntryId])).rows[0];
      assert.equal(original.status, 'REVERSED');
      assert.ok(original.reversed_by_entry_id);
      assert.equal((await q('SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND reversal_of_entry_id=$2',
        [f.tenantId, posted.journalEntryId])).rows[0].n, 1);
      const net = (await q(`SELECT (sum(debit)-sum(credit))::text AS n FROM accounting_journal_lines
        WHERE tenant_id=$1 AND entry_id=ANY($2::uuid[]) AND account_id=$3`,
        [f.tenantId, [posted.journalEntryId, original.reversed_by_entry_id], expenseAccountId])).rows[0].n;
      assert.equal(net, '0.00');
    });

    await t.test('excepción DB a mitad de un borrador revierte cabecera, líneas y auditoría; retry válido funciona', async () => {
      const key = randomUUID();
      await assert.rejects(call(() => journal.createManualEntry(req({ ...body,
        lines: [body.lines[0], { accountId: randomUUID(), credit: '0.10' }] }, {}, key))));
      assert.equal((await q('SELECT count(*)::int AS n FROM accounting_manual_entries WHERE tenant_id=$1 AND idempotency_key=$2',
        [f.tenantId, key])).rows[0].n, 0);
      const retry = await call(() => journal.createManualEntry(req(body, {}, key)));
      assert.equal(retry.status, 'DRAFT');
    });

    // Hechos operativos reales, asentados por el servicio canónico. No se mockea el mayor.
    for (const [currency, amount] of [['DOP', '100.00'], ['USD', '3.00']]) {
      await call(() => operations.createExpense(req({ branchId: f.branchId, businessDate: date,
        currency, expenseAccountId, payableAccountId, baseAmount: amount, taxAmount: '0', withholdingAmount: '0',
        description: `Gasto ${currency}`, idempotencyKey: randomUUID() })));
    }
    await t.test('Mayor: moneda base por defecto y USD explícito, sin sumar DOP con USD', async () => {
      const dop = await call(() => accounting.generalLedger(req({}, { accountId: expenseAccountId, from: date, to: date }))) as any;
      assert.equal(dop.lines.length, 3);
      assert.ok(dop.lines.every((line: any) => line.currency === 'DOP'));
      assert.equal(dop.lines.at(-1).runningBalance, '100.00');
      assert.equal(dop.currency, 'DOP');
      const usd = await call(() => accounting.generalLedger(req({}, { accountId: expenseAccountId, from: date, to: date, currency: 'USD' }))) as any;
      assert.deepEqual(usd.lines.map((line: any) => [line.currency, line.runningBalance]), [['USD', '3.00']]);
      const later = (await q('SELECT ($1::date+1)::text AS d', [date])).rows[0].d;
      const opening = await call(() => accounting.generalLedger(req({}, { accountId: expenseAccountId, from: later, to: later, currency: 'USD' }))) as any;
      assert.equal(opening.openingBalance, '3.00');
      assert.equal(opening.lines.length, 0);
    });
    await t.test('Diario: paginación y totales corresponden a una sola moneda', async () => {
      const dop = await call(() => journal.journalBook(req({}, { from: date, to: date, limit: 1 }))) as any;
      assert.equal(dop.totalDebit, '100.20');
      assert.equal(dop.totalCredit, '100.20');
      assert.equal(dop.totalEntries, 3);
      assert.equal(dop.currency, 'DOP');
      const usd = await call(() => journal.journalBook(req({}, { from: date, to: date, currency: 'USD' }))) as any;
      assert.equal(usd.totalDebit, '3.00');
      assert.equal(usd.totalCredit, '3.00');
      assert.ok(usd.entries.every((entry: any) => entry.currency === 'USD'));
    });
    await t.test('Exportación: rechaza un total multimoneda ambiguo antes de marcar asientos exportados', async () => {
      await assert.rejects(call(() => accounting.createExport(req({ format: 'CSV', from: date, to: date }))),
        (error: { code?: string }) => error.code === 'ACCOUNTING_EXPORT_CURRENCY_REQUIRED');
      assert.equal((await q('SELECT count(*)::int AS n FROM accounting_export_batches WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
      const usd = await call(() => accounting.createExport(req({ format: 'CSV', from: date, to: date, currency: 'USD' })));
      assert.equal(usd?.totalDebit, '3.00');
      assert.equal(usd?.currency, 'USD');
    });
    await t.test('Mayor: un registro retroactivo concurrente no mezcla apertura nueva con saldos corridos anteriores', async () => {
      const repository = await import('../src/modules/accounting/accounting.repository.js');
      const ledger = await withTenant(f.tenantId, async client => {
        const probe: typeof client = Object.create(client);
        let first = true;
        Object.defineProperty(probe, 'query', { value: async (sql: string, values: unknown[] = []) => {
          const result = await client.query(sql, values);
          if (first) {
            first = false;
            // Otro servicio/transacción confirma después de leer las líneas y antes de la segunda consulta.
            await call(() => operations.createExpense(req({ branchId: f.branchId, businessDate: yesterday,
              currency: 'USD', expenseAccountId, payableAccountId, baseAmount: '10', taxAmount: '0', withholdingAmount: '0',
              description: 'Registro retroactivo concurrente', idempotencyKey: randomUUID() })));
          }
          return result;
        } });
        return repository.generalLedger(probe, { tenantId: f.tenantId, accountId: expenseAccountId,
          currency: 'USD', branchId: null, from: date, to: date, limit: 500 });
      });
      assert.equal(ledger.openingBalance, '0.00');
      assert.equal(ledger.lines.at(-1).runningBalance, '3.00');
      const next = await call(() => accounting.generalLedger(req({}, { accountId: expenseAccountId,
        currency: 'USD', from: date, to: date }))) as any;
      assert.equal(next.openingBalance, '10.00');
      assert.equal(next.lines.at(-1).runningBalance, '13.00');
    });
    await t.test('200 líneas conservan centavos exactos por encima del rango entero seguro de JavaScript', async () => {
      const amount = '999999999999.99';
      const lines = Array.from({ length: 100 }, () => [
        { accountId: expenseAccountId, debit: amount }, { accountId: cashAccountId, credit: amount }
      ]).flat();
      const draft = await call(() => journal.createManualEntry(req({ ...body, lines }, {}, randomUUID())));
      assert.equal(draft.totalDebit, '99999999999999.00');
      assert.equal(draft.totalCredit, '99999999999999.00');
      const posted = await call(() => journal.postManualEntry(req({}, {}, undefined, f.officerId, { manualEntryId: draft.id })));
      const sums = (await q(`SELECT sum(debit)::text AS d, sum(credit)::text AS c FROM accounting_journal_lines
        WHERE tenant_id=$1 AND entry_id=$2`, [f.tenantId, posted.journalEntryId])).rows[0];
      assert.deepEqual(sums, { d: '99999999999999.00', c: '99999999999999.00' });
    });

    await t.test('posting y reverso simultáneos terminan asentados o compensados, nunca parcialmente', async () => {
      const draft = await call(() => journal.createManualEntry(req(body, {}, randomUUID())));
      const results = await Promise.allSettled([
        call(() => journal.postManualEntry(req({}, {}, undefined, f.officerId, { manualEntryId: draft.id }))),
        call(() => journal.reverseManualEntry(req({ reason: 'Corrección durante posteo' }, {}, undefined, f.officerId,
          { manualEntryId: draft.id })))
      ]);
      assert.equal(results[0].status, 'fulfilled');
      const entries = (await q(`SELECT id,status,reversal_of_entry_id,reversed_by_entry_id
        FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2 ORDER BY entry_number`, [f.tenantId, draft.id])).rows;
      if (results[1].status === 'fulfilled') {
        assert.equal(entries.length, 2);
        assert.equal(entries[0].status, 'REVERSED');
        assert.equal(entries[1].reversal_of_entry_id, entries[0].id);
      } else {
        assert.equal(entries.length, 1);
        assert.equal(entries[0].status, 'POSTED');
        assert.equal((results[1] as PromiseRejectedResult).reason.code, 'ACCOUNTING_MANUAL_ENTRY_NOT_POSTED');
      }
    });

    await t.test('ajustes independientes concurrentes preservan numeración única, balance y origen', async () => {
      const drafts = await Promise.all(['0.01', '0.99'].map(amount => call(() => journal.createManualEntry(req({ ...body,
        lines: [{ accountId: expenseAccountId, debit: amount }, { accountId: cashAccountId, credit: amount }] }, {}, randomUUID())))));
      const posted = await Promise.all(drafts.map(draft => call(() => journal.postManualEntry(req({}, {}, undefined,
        f.officerId, { manualEntryId: draft.id })))));
      assert.equal(new Set(posted.map(item => item.journalEntryId)).size, 2);
      assert.equal((await q(`SELECT count(*)::int AS n FROM (SELECT entry_id FROM accounting_journal_lines
        WHERE tenant_id=$1 GROUP BY entry_id HAVING sum(debit)<>sum(credit)) broken`, [f.tenantId])).rows[0].n, 0);
      assert.equal((await q(`SELECT count(*)::int AS n FROM accounting_journal_entries j LEFT JOIN accounting_events e
        ON e.tenant_id=j.tenant_id AND e.id=j.event_id WHERE j.tenant_id=$1 AND j.entry_kind='POSTING' AND e.id IS NULL`,
        [f.tenantId])).rows[0].n, 0);
    });

    await t.test('conciliar/cerrar y desmarcar simultáneamente no dejan un cierre con movimientos pendientes', async () => {
      const bank = await call(async () => operations.createBankAccount(req({ branchId: f.branchId,
        name: 'Banco P0-3', currency: 'DOP', glAccountId: await account('1120') })));
      await call(() => operations.createExpense(req({ branchId: f.branchId, businessDate: date, currency: 'DOP',
        expenseAccountId, paidFromBankAccountId: bank.id, baseAmount: '40', taxAmount: '0', withholdingAmount: '0',
        description: 'Salida banco P0-3', idempotencyKey: randomUUID() })));
      const recon = await call(() => operations.createBankReconciliation(req({ bankAccountId: bank.id,
        statementDate: date, statementBalance: '-40' })));
      const lineId = recon.movements[0].journalLineId as string;
      const params = { reconciliationId: recon.id, journalLineId: lineId };
      const match = () => call(() => operations.matchBankMovement(req({ journalLineId: lineId, bankDate: date,
        bankReference: 'EST-P0-3' }, {}, undefined, f.ownerId, params)));
      await match();
      const close = () => call(() => operations.closeBankReconciliation(req({}, {}, undefined, f.ownerId, params)));
      await Promise.allSettled([close(), call(() => operations.unmatchBankMovement(req({}, {}, undefined, f.ownerId, params)))]);
      const state = await call(() => operations.getBankReconciliation(req({}, {}, undefined, f.ownerId, params)));
      if (state.status === 'RECONCILED') assert.equal(state.unreconciledMovements, 0);
      else { assert.equal(state.status, 'OPEN'); await match(); }
      const [one, two] = await Promise.all([close(), close()]);
      assert.equal(one.status, 'RECONCILED');
      assert.equal(two.id, one.id);
      assert.equal((await q(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
        AND action='ACCOUNTING_BANK_RECONCILIATION_CLOSED' AND entity_id=$2`, [f.tenantId, recon.id])).rows[0].n, 1);
    });

    await t.test('dos cierres formales dejan una transición y bloquean posting posterior', async () => {
      const repository = await import('../src/modules/accounting/accounting.repository.js');
      await q('UPDATE organizations SET cash_module_enabled=false WHERE id=$1', [f.tenantId]);
      const period = await withTenant(f.tenantId, client => repository.periodForDate(client, f.tenantId, '2000-01-15'));
      const close = () => call(() => accounting.closePeriod(req({ reason: 'Cierre concurrente P0-3' }, {}, undefined,
        f.ownerId, { periodId: period.id })));
      const results = await Promise.allSettled([close(), close()]);
      assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
      assert.equal((await q(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
        AND action='ACCOUNTING_PERIOD_CLOSED' AND entity_id=$2`, [f.tenantId, period.id])).rows[0].n, 1);
      const draft = await call(() => journal.createManualEntry(req({ ...body, accountingDate: '2000-01-15' }, {}, randomUUID())));
      await assert.rejects(call(() => journal.postManualEntry(req({}, {}, undefined, f.officerId, { manualEntryId: draft.id }))),
        error => String((error as Error).message).includes('ACCOUNTING_PERIOD_CLOSED'));
    });

    await t.test('planes reales del Mayor, balance, estados y conciliación se ejecutan sin índices especulativos', async (pt) => {
      const repository = await import('../src/modules/accounting/accounting.repository.js');
      const financial = await import('../src/modules/financial-reporting/financial-reporting.repository.js');
      await withTenant(f.tenantId, async client => {
        const queries: Array<{ sql: string; values: unknown[] }> = [];
        const probe: typeof client = Object.create(client);
        Object.defineProperty(probe, 'query', { value: (sql: string, values: unknown[] = []) => {
          queries.push({ sql, values }); return client.query(sql, values);
        } });
        const filters = { currency: 'DOP', branchId: null, allowedBranchIds: null, productId: null,
          officerUserId: null, cashRegisterId: null, bankAccountId: null };
        await repository.generalLedger(probe, { tenantId: f.tenantId, accountId: expenseAccountId,
          currency: 'DOP', branchId: null, from: date, to: date, limit: 500 });
        await repository.trialBalance(probe, { tenantId: f.tenantId, currency: 'DOP', branchId: null, from: date, to: date });
        await financial.accountSums(probe, f.tenantId, filters, [{ from: null, to: date }, { from: date, to: date }]);
        await financial.portfolioSubledger(probe, f.tenantId, filters, date, ['PRINCIPAL_RECEIVABLE']);
        for (const [index, query] of queries.entries()) {
          const plan = (await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.sql}`, query.values)).rows[0]['QUERY PLAN'][0];
          assert.ok(plan.Plan);
          pt.diagnostic(`Consulta ${index + 1}: ${plan.Plan['Node Type']}; ejecución ${plan['Execution Time']} ms; fixture aislada, no benchmark productivo.`);
        }
      });
    });
  });
