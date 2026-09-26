import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Diario general de partida doble (139) contra PostgreSQL:
 *
 *   1. un asiento manual nace en borrador fuera del diario; la creación es
 *      idempotente; una línea con débito y crédito, una cuenta agrupadora o
 *      una cuenta de un subledger no entran;
 *   2. maker-checker en el servicio y en la base; asentar crea hecho, asiento
 *      numerado y líneas en una transacción; dos posteos simultáneos, uno;
 *   3. POSTED es inmutable: ni UPDATE ni DELETE, ni una línea más;
 *   4. la corrección es un reverso enlazado; nunca se edita el histórico;
 *   5. saldo de apertura por partida doble sobre cuentas de balance;
 *   6. períodos: ejercicio, cierre blando (solo ajustes manuales) y cierre;
 *   7. Libro Diario, Mayor y Balance de Comprobación jerárquico.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: diario general, asientos manuales y períodos (139)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const accountingService = await import('../src/modules/accounting/accounting.service.js');

  let f: CashFixture;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 139);
    f = await seedCashTenant(setup, { label: 'Diario' });
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [f.tenantId]);
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, f.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[f.ownerId, f.officerId, f.cashierId]]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const as = (
    userId: string, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, unknown> = {}, idempotencyKey?: string
  ) => {
    const request = fakeRequest(f, userId, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    request.query = query;
    request.get = (name: string) => (name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined);
    return request as Request;
  };
  const maker = (body: unknown = {}, params: Record<string, string> = {}, query: Record<string, unknown> = {}, key?: string) =>
    as(f.ownerId, body, params, query, key);
  const checker = (body: unknown = {}, params: Record<string, string> = {}) => as(f.officerId, body, params);
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code || String(error?.message).startsWith(code), `esperaba ${code}`);
  const accountId = async (code: string) =>
    (await q(`SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [f.tenantId, code])).rows[0].id as string;
  const today = async () =>
    (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const draft = async (
    lines: Array<{ code: string; debit?: string; credit?: string }>,
    options: { entryType?: 'MANUAL' | 'OPENING_BALANCE'; key?: string; description?: string } = {}
  ) => withBranch(f, async () => journal.createManualEntry(maker({
    entryType: options.entryType ?? 'MANUAL',
    branchId: f.branchId,
    accountingDate: await today(),
    description: options.description ?? 'Registro de gastos administrativos',
    lines: await Promise.all(lines.map(async (line) => ({
      accountId: await accountId(line.code), debit: line.debit ?? '0', credit: line.credit ?? '0'
    })))
  }, {}, {}, options.key ?? randomUUID()))) as Promise<any>;
  const post = (id: string, user = f.officerId) =>
    withBranch(f, () => journal.postManualEntry(as(user, {}, { manualEntryId: id }))) as Promise<any>;

  let posted: any;
  await t.test('1. el borrador vive fuera del diario; crear es idempotente; líneas inválidas no entran', async () => {
    const key = randomUUID();
    const first = await draft([{ code: '5300', debit: '1500' }, { code: '1101', credit: '1500' }], { key });
    assert.equal(first.status, 'DRAFT');
    assert.equal(first.balanced, true);
    const replay = await draft([{ code: '5300', debit: '1500' }, { code: '1101', credit: '1500' }], { key });
    assert.equal(replay.id, first.id);
    assert.equal(replay.idempotentReplay, true);
    assert.equal((await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type='accounting_manual_entry'`, [f.tenantId])).rows[0].n, 0,
      'Un borrador no es un asiento: ningún saldo lo cuenta.');
    // Débito y crédito en la misma línea: ni el servicio ni la base.
    await assert.rejects(draft([{ code: '5300', debit: '10', credit: '10' }, { code: '1101', credit: '10' }]));
    await assert.rejects(q(`INSERT INTO accounting_manual_entry_lines (tenant_id, manual_entry_id, line_number, account_id, debit, credit, currency, transaction_amount)
      VALUES ($1,$2,9,$3,10,10,'DOP',20)`, [f.tenantId, first.id, await accountId('5300')]), (error: any) => error.code === '23514');
    // Una cuenta agrupadora y una cuenta de un subledger tampoco.
    await rejects(draft([{ code: '53', debit: '10' }, { code: '1101', credit: '10' }]), 'ACCOUNTING_ACCOUNT_NOT_POSTABLE');
    await rejects(draft([{ code: '1200', debit: '10' }, { code: '1101', credit: '10' }]), 'ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED');
    posted = first;
  });

  await t.test('2. maker-checker, cuadre y posteo atómico con número secuencial', async () => {
    // Quien prepara no asienta: ni por el servicio ni por la base.
    await rejects(post(posted.id, f.ownerId), 'ACCOUNTING_MANUAL_ENTRY_SELF_POSTING');
    await rejects(q(`SELECT accounting_post_manual_entry_139($1, $2, $3)`, [f.tenantId, posted.id, f.ownerId]), 'ACCOUNTING_MANUAL_ENTRY_SELF_POSTING');
    // Ni un hecho manual inventado ni un documento marcado a mano.
    await rejects(q(`INSERT INTO accounting_events (tenant_id, branch_id, operation_type, source_type, source_id, business_date, currency, amount, description, status, idempotency_key, created_by)
      VALUES ($1,$2,'MANUAL_JOURNAL','accounting_manual_entry',$3,CURRENT_DATE,'DOP',1500,'Hecho inventado','PENDING',$4,$5)`,
    [f.tenantId, f.branchId, posted.id, `x:${randomUUID()}`, f.ownerId]), 'ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED');
    await rejects(q(`UPDATE accounting_manual_entries SET status='POSTED' WHERE id=$1`, [posted.id]), 'ACCOUNTING_MANUAL_ENTRY_POSTING_REQUIRED');
    // Descuadrado: no se asienta.
    const unbalanced = await draft([{ code: '5300', debit: '100' }, { code: '1101', credit: '90' }]);
    assert.equal(unbalanced.balanced, false);
    await rejects(post(unbalanced.id), 'ACCOUNTING_ENTRY_NOT_BALANCED');

    const before = (await q(`SELECT coalesce(max(entry_number), 0)::bigint AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    const result = await post(posted.id);
    assert.equal(result.status, 'POSTED');
    const entry = (await q(`SELECT entry_number::bigint AS n, entry_type, source_module, created_by, posted_by, status, amount::text
       FROM accounting_journal_entries WHERE id=$1`, [result.journalEntryId])).rows[0];
    assert.ok(BigInt(entry.n) > BigInt(before));
    assert.deepEqual(
      { type: entry.entry_type, module: entry.source_module, maker: entry.created_by, checker: entry.posted_by, status: entry.status, amount: entry.amount },
      { type: 'MANUAL', module: 'ACCOUNTING', maker: f.ownerId, checker: f.officerId, status: 'POSTED', amount: '1500.00' }
    );
    const totals = (await q(`SELECT sum(debit)::text AS d, sum(credit)::text AS c, bool_and((debit > 0) <> (credit > 0)) AS xor
       FROM accounting_journal_lines WHERE tenant_id=$1 AND entry_id=$2`, [f.tenantId, result.journalEntryId])).rows[0];
    assert.deepEqual(totals, { d: '1500.00', c: '1500.00', xor: true });
    // Dos posteos simultáneos del mismo documento: un solo asiento.
    const second = await draft([{ code: '5300', debit: '200' }, { code: '1101', credit: '200' }]);
    const [one, two] = await Promise.all([post(second.id), post(second.id)]);
    assert.equal(one.journalEntryId, two.journalEntryId);
    assert.equal((await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2`, [f.tenantId, second.id])).rows[0].n, 1);
    posted = result;
  });

  await t.test('3. un asiento asentado no se edita ni se borra, y no admite otra línea', async () => {
    const entryId = posted.journalEntryId as string;
    await rejects(q(`UPDATE accounting_journal_entries SET description='Otra cosa' WHERE id=$1`, [entryId]), 'ACCOUNTING_ENTRY_IMMUTABLE');
    await assert.rejects(q(`DELETE FROM accounting_journal_entries WHERE id=$1`, [entryId]));
    await rejects(q(`UPDATE accounting_journal_lines SET amount = amount + 1 WHERE entry_id=$1`, [entryId]), 'ACCOUNTING_LINE_IMMUTABLE');
    await assert.rejects(q(`DELETE FROM accounting_journal_lines WHERE entry_id=$1`, [entryId]));
    // Una línea suelta descuadra el asiento: la base lo rechaza al confirmar.
    await assert.rejects(q(`INSERT INTO accounting_journal_lines (tenant_id, entry_id, account_id, direction, amount, branch_id)
      VALUES ($1,$2,$3,'DEBIT',1,$4)`, [f.tenantId, entryId, await accountId('5300'), f.branchId]));
    // El documento asentado tampoco cambia.
    await rejects(withBranch(f, () => journal.updateManualEntry(maker({
      expectedVersion: posted.version, branchId: f.branchId, accountingDate: posted.accountingDate,
      description: 'Cambio tardío', lines: posted.lines.map((line: any) => ({ accountId: line.accountId, debit: line.debit, credit: line.credit }))
    }, { manualEntryId: posted.id }))), 'ACCOUNTING_MANUAL_ENTRY_IMMUTABLE');
    await rejects(q(`DELETE FROM accounting_manual_entries WHERE id=$1`, [posted.id]), 'ACCOUNTING_MANUAL_ENTRY_CANNOT_BE_DELETED');
  });

  await t.test('4. la corrección es un reverso enlazado, con las líneas invertidas', async () => {
    await rejects(withBranch(f, () => journal.reverseManualEntry(checker({ reason: 'Fecha anterior', accountingDate: '2000-01-01' }, { manualEntryId: posted.id }))),
      'ACCOUNTING_ENTRY_REVERSAL_INVALID');
    const reversed = await withBranch(f, () => journal.reverseManualEntry(checker({ reason: 'Gasto registrado dos veces' }, { manualEntryId: posted.id }))) as any;
    const original = (await q(`SELECT status, reversed_by_entry_id, correlation_id FROM accounting_journal_entries WHERE id=$1`, [posted.journalEntryId])).rows[0];
    const reversal = (await q(`SELECT entry_type, reversal_of_entry_id, correlation_id FROM accounting_journal_entries WHERE id=$1`, [reversed.reversalEntryId])).rows[0];
    assert.equal(original.status, 'REVERSED');
    assert.equal(original.reversed_by_entry_id, reversed.reversalEntryId);
    assert.deepEqual(reversal, { entry_type: 'REVERSAL', reversal_of_entry_id: posted.journalEntryId, correlation_id: original.correlation_id });
    const inverted = (await q(`SELECT account.code, line.debit::text AS d, line.credit::text AS c FROM accounting_journal_lines line
       JOIN accounting_chart_of_accounts account ON account.id = line.account_id
      WHERE line.tenant_id=$1 AND line.entry_id=$2 ORDER BY account.code`, [f.tenantId, reversed.reversalEntryId])).rows;
    assert.deepEqual(inverted, [{ code: '1101', d: '1500.00', c: '0.00' }, { code: '5300', d: '0.00', c: '1500.00' }]);
    await rejects(withBranch(f, () => journal.reverseManualEntry(checker({ reason: 'Otra vez' }, { manualEntryId: posted.id }))), 'ACCOUNTING_ENTRY_ALREADY_REVERSED');
  });

  await t.test('5. saldo de apertura: partida doble sobre cuentas de balance, sin campo de saldo', async () => {
    const columns = (await q(`SELECT column_name FROM information_schema.columns WHERE table_name='accounting_chart_of_accounts' AND column_name ILIKE '%balance%' AND column_name <> 'normal_balance'`)).rows;
    assert.deepEqual(columns, [], 'La cuenta no tiene un saldo editable: el saldo sale de las líneas.');
    await rejects(draft([{ code: '1120', debit: '100' }, { code: '4100', credit: '100' }], { entryType: 'OPENING_BALANCE' }),
      'ACCOUNTING_OPENING_BALANCE_ACCOUNT_INVALID');
    const opening = await draft([{ code: '1120', debit: '50000' }, { code: '3100', credit: '50000' }],
      { entryType: 'OPENING_BALANCE', description: 'Saldos iniciales al migrar' });
    const result = await post(opening.id);
    const entry = (await q(`SELECT entry_type, operation_type FROM accounting_journal_entries WHERE id=$1`, [result.journalEntryId])).rows[0];
    assert.deepEqual(entry, { entry_type: 'OPENING_BALANCE', operation_type: 'OPENING_BALANCE' });
  });

  await t.test('6. períodos: ejercicio, cierre blando solo para ajustes y cierre formal', async () => {
    const date = await today();
    const period = (await q(`SELECT id, fiscal_year, status FROM accounting_periods WHERE tenant_id=$1 AND $2::date BETWEEN period_start AND period_end`, [f.tenantId, date])).rows[0];
    assert.equal(period.fiscal_year, Number(date.slice(0, 4)));
    await withBranch(f, () => journal.softClosePeriod(as(f.ownerId, { reason: 'Revisión de fin de mes' }, { periodId: period.id })));
    assert.equal((await q(`SELECT status FROM accounting_periods WHERE id=$1`, [period.id])).rows[0].status, 'SOFT_CLOSED');
    // Un hecho operativo ya no entra; un ajuste manual sí (la regla que aplican
    // las guardas del hecho y del asiento).
    const accepts = (await q(`SELECT accounting_period_accepts_139('SOFT_CLOSED', 'LOAN_PAYMENT') AS operational,
       accounting_period_accepts_139('SOFT_CLOSED', 'MANUAL_JOURNAL') AS manual,
       accounting_period_accepts_139('CLOSED', 'MANUAL_JOURNAL') AS closed`)).rows[0];
    assert.deepEqual(accepts, { operational: false, manual: true, closed: false });
    const adjustment = await draft([{ code: '5300', debit: '75' }, { code: '1101', credit: '75' }], { description: 'Ajuste de cierre' });
    assert.equal((await post(adjustment.id)).status, 'POSTED');
    await withBranch(f, () => journal.softReopenPeriod(as(f.ownerId, { reason: 'Se reabre la revisión' }, { periodId: period.id })));
    assert.equal((await q(`SELECT status FROM accounting_periods WHERE id=$1`, [period.id])).rows[0].status, 'OPEN');
    const transitions = (await q(`SELECT previous_status, next_status FROM accounting_period_transitions WHERE tenant_id=$1 AND period_id=$2 ORDER BY created_at`, [f.tenantId, period.id])).rows;
    assert.deepEqual(transitions.map((row: any) => `${row.previous_status}→${row.next_status}`), ['OPEN→SOFT_CLOSED', 'SOFT_CLOSED→OPEN']);
    // El estado solo cambia por el flujo formal.
    await rejects(q(`UPDATE accounting_periods SET status='CLOSED' WHERE id=$1`, [period.id]), 'ACCOUNTING_PERIOD_WORKFLOW_REQUIRED');
  });

  await t.test('7. Libro Diario, Mayor y Balance de Comprobación jerárquico', async () => {
    const date = await today();
    const book = await withBranch(f, () => journal.journalBook(maker({}, {}, { from: date, to: date }))) as any;
    assert.equal(book.balanced, true);
    assert.equal(book.totalDebit, book.totalCredit);
    const numbers = book.entries.map((entry: any) => BigInt(entry.entryNumber));
    assert.deepEqual([...numbers].sort((a, b) => (a < b ? -1 : 1)), numbers, 'en orden de número');
    assert.ok(book.entries.every((entry: any) => entry.lines.length >= 2));
    const trial = await withBranch(f, () => accountingService.trialBalance(maker({}, {}, { from: date, to: date }))) as any;
    const dop = trial.totals.find((row: any) => row.currency === 'DOP');
    assert.equal(dop.periodDebits, dop.periodCredits);
    const expense = trial.hierarchy.find((row: any) => row.accountCode === '5300');
    const group = trial.hierarchy.find((row: any) => row.accountCode === '53');
    const root = trial.hierarchy.find((row: any) => row.accountCode === '5');
    assert.equal(expense.closingBalance, '275.00', '1,500 + 200 − 1,500 (reverso) + 75');
    assert.equal(group.closingBalance, expense.closingBalance);
    assert.equal(root.isGroup, true);
    assert.equal(root.closingDebit, '275.00');
    const mayor = await withBranch(f, () => accountingService.generalLedger(maker({}, {}, {
      accountId: expense.accountId, from: date, to: date
    }))) as any;
    assert.ok(mayor.lines.every((line: any) => line.entryNumber));
    assert.equal(mayor.lines.at(-1).runningBalance, '275.00');
    const detail = await withBranch(f, () => accountingService.entryDetail(maker({}, { entryId: mayor.lines[0].entryId }))) as any;
    assert.equal(detail.balanced, true);
    assert.ok(detail.lines.length >= 2, 'del mayor al asiento y a sus líneas');
  });
});
