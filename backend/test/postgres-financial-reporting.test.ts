import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Estados financieros (143) contra PostgreSQL, con asientos reales en un año
 * cerrado de calendario (Y = año anterior) para que las fechas no dependan de
 * hoy:
 *
 *   Y-1-06-15  apertura: Caja 50 000 / Capital 50 000; otros ingresos 1 000
 *   Y-03-10    gasto pagado en efectivo 2 000
 *   Y-04-05    otros ingresos cobrados 3 000
 *   Y-04-06    compra de activo fijo 10 000 en efectivo
 *   Y-04-07    préstamo recibido 20 000
 *   Y-04-08    depreciación 500 (contracuenta de activo)
 *   Y-04-09    provisión de gasto 700, luego reversada
 *   Y-04-10    0,40 en dos líneas de gasto (redondeo)
 *   Y-04-11    gasto de 300 en una segunda sucursal
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: estados financieros sobre el diario asentado (143)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reporting = await import('../src/modules/financial-reporting/financial-reporting.service.js');
  const { governancePropose, governanceReview, mappingPreview } = await import('../src/modules/reports/report-governance.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');

  let f: CashFixture;
  let branchB: string;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 143);
    f = await seedCashTenant(setup, { label: 'Estados' });
    await setup.query('UPDATE organizations SET cash_module_enabled = false WHERE id = $1', [f.tenantId]);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    branchB = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'SUC-B', 'Sucursal B', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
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

  const context = { ...f.branchContext, allowedBranchIds: [f.branchId, branchB] };
  const as = (userId: string, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, unknown> = {}, key?: string) => {
    const request = fakeRequest(f, userId, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    request.query = query;
    request.branchContext = context;
    request.get = (name: string) => (name.toLowerCase() === 'idempotency-key' ? key : undefined);
    return request as Request;
  };
  const call = <T>(work: () => Promise<T>) => withBranch({ ...f, branchContext: context }, work);
  const q = (sql: string, params: unknown[] = []) => withTenant(f.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code || String(error?.message).startsWith(code), `esperaba ${code}`);
  const accountId = async (code: string) =>
    (await q(`SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [f.tenantId, code])).rows[0].id as string;
  const today = (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const Y = Number(today.slice(0, 4)) - 1;

  async function entry(date: string, lines: Array<{ code: string; debit?: string; credit?: string }>,
    options: { type?: 'MANUAL' | 'OPENING_BALANCE'; branchId?: string; description?: string } = {}) {
    const draft = await call(async () => journal.createManualEntry(as(f.ownerId, {
      entryType: options.type ?? 'MANUAL', branchId: options.branchId ?? f.branchId, accountingDate: date,
      description: options.description ?? `Asiento ${date}`,
      lines: await Promise.all(lines.map(async (line) => ({ accountId: await accountId(line.code), debit: line.debit ?? '0', credit: line.credit ?? '0' })))
    }, {}, {}, randomUUID()))) as any;
    return call(() => journal.postManualEntry(as(f.officerId, {}, { manualEntryId: draft.id }))) as Promise<any>;
  }
  const statement = (name: string, query: Record<string, unknown>) =>
    call(() => reporting.getStatement(as(f.ownerId, {}, { statement: name }, query))) as Promise<any>;
  const row = (report: any, label: string) => report.rows.find((item: any) => item.label === label);
  const lineOfAccount = async (statementName: string, code: string) => (await q(
    `SELECT l.id, l.label FROM accounting_report_account_mappings m JOIN accounting_report_lines l ON l.id = m.report_line_id
       JOIN accounting_chart_of_accounts a ON a.id = m.account_id WHERE m.tenant_id=$1 AND m.statement=$2 AND a.code=$3`,
    [f.tenantId, statementName, code])).rows[0] as { id: string; label: string };
  const april = { from: `${Y}-04-01`, to: `${Y}-04-30` };

  await t.test('0. asientos reales en varios períodos, sucursales y un reverso', async () => {
    await entry(`${Y - 1}-06-15`, [{ code: '1101', debit: '50000' }, { code: '3100', credit: '50000' }], { type: 'OPENING_BALANCE' });
    await entry(`${Y - 1}-06-15`, [{ code: '1101', debit: '1000' }, { code: '4990', credit: '1000' }]);
    await entry(`${Y}-03-10`, [{ code: '5300', debit: '2000' }, { code: '1101', credit: '2000' }]);
    await entry(`${Y}-04-05`, [{ code: '1101', debit: '3000' }, { code: '4990', credit: '3000' }]);
    await entry(`${Y}-04-06`, [{ code: '1500', debit: '10000' }, { code: '1101', credit: '10000' }]);
    await entry(`${Y}-04-07`, [{ code: '1101', debit: '20000' }, { code: '2400', credit: '20000' }]);
    await entry(`${Y}-04-08`, [{ code: '5700', debit: '500' }, { code: '1590', credit: '500' }]);
    const provision = await entry(`${Y}-04-09`, [{ code: '5990', debit: '700' }, { code: '2320', credit: '700' }]);
    await call(() => journal.reverseManualEntry(as(f.officerId, { reason: 'Provisión duplicada', accountingDate: `${Y}-04-09` },
      { manualEntryId: provision.id })));
    await entry(`${Y}-04-10`, [{ code: '5300', debit: '0.40' }, { code: '5500', debit: '0.40' }, { code: '2320', credit: '0.80' }]);
    await entry(`${Y}-04-11`, [{ code: '5300', debit: '300' }, { code: '2320', credit: '300' }], { branchId: branchB });
    const reversed = (await q(`SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND reversal_of_entry_id IS NOT NULL`,
      [f.tenantId])).rows[0].n;
    assert.equal(reversed, 1);
  });

  await t.test('1. estado de situación: ACTIVO = PASIVO + PATRIMONIO, con resultados sin cerrar', async () => {
    const report = await statement('BALANCE_SHEET', { to: april.to, comparison: 'PREVIOUS_PERIOD' });
    assert.deepEqual(report.validations.filter((item: any) => item.severity === 'ERROR'), []);
    const current = report.totals.current;
    // Caja 50 000 + 1 000 − 2 000 + 3 000 − 10 000 + 20 000 = 62 000; activo fijo neto 9 500.
    assert.equal(current.assets, '71500.00');
    assert.equal(current.liabilities, '20300.80');
    assert.equal(current.difference, '0.00');
    assert.equal(row(report, 'Resultados de ejercicios anteriores sin cerrar').amounts.current, '1000.00');
    assert.equal(row(report, 'Resultado del ejercicio en curso (sin cerrar)').amounts.current, '199.20', '3 000 − 2 000 − 500 − 0,80 − 300; la provisión reversada no cuenta');
    // Comparativo al cierre del mes anterior.
    assert.equal(report.comparative.to, `${Y}-03-31`);
    assert.equal(report.totals.comparative.assets, '49000.00');
    assert.equal(report.totals.comparative.difference, '0.00');
  });

  await t.test('2. contracuentas: la depreciación resta dentro del activo fijo', async () => {
    const report = await statement('BALANCE_SHEET', { to: april.to });
    const ppe = await lineOfAccount('BALANCE_SHEET', '15');
    assert.equal(report.rows.find((item: any) => item.lineId === ppe.id).amounts.current, '9500.00');
    const drill = await call(() => reporting.getLineAccounts(as(f.ownerId, {}, { statement: 'BALANCE_SHEET', lineId: ppe.id }, { to: april.to }))) as any;
    assert.deepEqual(drill.accounts.map((item: any) => [item.accountCode, item.normalBalance, item.amounts.current]),
      [['1500', 'DEBIT', '10000.00'], ['1590', 'CREDIT', '-500.00']]);
  });

  await t.test('3. estado de resultados: período, comparativo, acumulado y reversos neutros', async () => {
    const report = await statement('INCOME_STATEMENT', { ...april, comparison: 'PREVIOUS_PERIOD', ytd: 'true' });
    assert.deepEqual(report.validations.filter((item: any) => item.severity === 'ERROR'), []);
    assert.deepEqual(report.totals.current, { income: '3000.00', expense: '800.80', result: '2199.20' });
    assert.deepEqual(report.totals.comparative, { income: '0.00', expense: '2000.00', result: '-2000.00' });
    assert.deepEqual(report.totals.ytd, { income: '3000.00', expense: '2800.80', result: '199.20' });
    assert.equal(row(report, 'Resultado del período').amounts.current, '2199.20');
    // El gasto provisionado y reversado no deja rastro en resultados.
    const other = await lineOfAccount('INCOME_STATEMENT', '59');
    assert.equal(report.rows.find((item: any) => item.lineId === other.id).amounts.current, '0.00');
    const previousYear = await statement('INCOME_STATEMENT', { ...april, comparison: 'PREVIOUS_YEAR' });
    assert.equal(previousYear.comparative.from, `${Y - 1}-04-01`);
    assert.equal(previousYear.totals.comparative.result, '0.00');
  });

  await t.test('4. saldos cero: fuera del drill-down, presentes en el balance de comprobación', async () => {
    const other = await lineOfAccount('INCOME_STATEMENT', '59');
    const drill = await call(() => reporting.getLineAccounts(as(f.ownerId, {}, { statement: 'INCOME_STATEMENT', lineId: other.id }, april))) as any;
    assert.deepEqual(drill.accounts, [], 'Una cuenta en cero no ensucia el detalle.');
    const trial = await statement('TRIAL_BALANCE', april);
    assert.deepEqual(trial.validations, []);
    assert.equal(trial.totals.debits, trial.totals.credits);
    const zero = trial.rows.find((item: any) => item.accountCode === '5990');
    assert.deepEqual([zero.debits, zero.credits, zero.closing], ['700.00', '700.00', '0.00']);
    const allowance = trial.rows.find((item: any) => item.accountCode === '1590');
    assert.equal(allowance.closingNatural, '-500.00', 'Contracuenta negativa en su clase.');
  });

  await t.test('5. multisucursal y filtros de dimensión', async () => {
    const all = await statement('INCOME_STATEMENT', april);
    const a = await statement('INCOME_STATEMENT', { ...april, branchId: f.branchId });
    const b = await statement('INCOME_STATEMENT', { ...april, branchId: branchB });
    assert.equal(b.totals.current.expense, '300.00');
    assert.equal((Number(a.totals.current.result) + Number(b.totals.current.result)).toFixed(2), all.totals.current.result);
    const sheetB = await statement('BALANCE_SHEET', { to: april.to, branchId: branchB });
    assert.equal(sheetB.totals.current.difference, '0.00', 'Cada asiento de la sucursal B cuadra en la sucursal B.');
    const product = await statement('INCOME_STATEMENT', { ...april, productId: randomUUID() });
    assert.deepEqual(product.totals.current, { income: '0.00', expense: '0.00', result: '0.00' });
    await assert.rejects(statement('INCOME_STATEMENT', { ...april, from: april.to, to: april.from }),
      (error: any) => error?.name === 'ZodError', 'Un rango invertido no se consulta.');
    const usd = await statement('INCOME_STATEMENT', { ...april, currency: 'USD' });
    assert.equal(usd.totals.current.result, '0.00', 'Otra moneda no se mezcla ni se convierte.');
  });

  await t.test('6. drill-down: estado → línea → cuenta → asiento → línea → operación original', async () => {
    const report = await statement('BALANCE_SHEET', { to: april.to });
    const cashLine = await lineOfAccount('BALANCE_SHEET', '11');
    const line = report.rows.find((item: any) => item.lineId === cashLine.id);
    assert.equal(line.amounts.current, '62000.00');
    const accounts = await call(() => reporting.getLineAccounts(as(f.ownerId, {}, { statement: 'BALANCE_SHEET', lineId: cashLine.id }, { to: april.to }))) as any;
    const cash = accounts.accounts.find((item: any) => item.accountCode === '1101');
    assert.equal(cash.amounts.current, '62000.00');
    const lines = await call(() => reporting.getAccountLines(as(f.ownerId, {}, { accountId: cash.accountId }, { to: april.to }))) as any;
    assert.equal(lines.total, 6);
    const purchase = lines.rows.find((item: any) => item.date === `${Y}-04-06`);
    assert.equal(purchase.credit, '10000.00');
    assert.equal(purchase.source.kind, 'MANUAL_ENTRY');
    assert.equal(purchase.source.label, `Asiento ${Y}-04-06`);
    const entry = (await q(`SELECT source_type, source_id FROM accounting_journal_entries WHERE id=$1`, [purchase.entryId])).rows[0];
    assert.equal(entry.source_type, 'accounting_manual_entry');
    assert.equal(entry.source_id, purchase.source.manualEntryId, 'La línea lleva hasta el documento que la originó.');
    const sum = lines.rows.reduce((total: number, item: any) => total + Math.round(Number(item.debit) * 100) - Math.round(Number(item.credit) * 100), 0);
    assert.equal(sum, 6200000, 'La suma del detalle es el importe de la línea del estado.');
  });

  await t.test('7. redondeo: escala en unidades conserva el total exacto y advierte la diferencia', async () => {
    const exact = await statement('INCOME_STATEMENT', april);
    assert.equal(exact.totals.current.expense, '800.80');
    const units = await statement('INCOME_STATEMENT', { ...april, scale: 'UNITS' });
    assert.equal(row(units, 'Total gastos').amounts.current, '801.00');
    const presented = units.rows.filter((item: any) => item.kind === 'LINE' && item.section === 'EXPENSE')
      .reduce((total: number, item: any) => total + Number(item.amounts.current), 0);
    assert.equal(presented, 800, '300,40 → 300; 0,40 → 0; 500 → 500.');
    assert.ok(units.validations.some((item: any) => item.code === 'ROUNDING_DIFFERENCE'));
    assert.deepEqual(exact.validations.filter((item: any) => item.code === 'ROUNDING_DIFFERENCE'), []);
  });

  await t.test('8. flujo de efectivo configurable: sin regla no se inventa clasificación', async () => {
    const before = await statement('CASH_FLOW', april);
    assert.equal(before.totals.net, '13000.00');
    assert.equal(before.totals.closingCash, '62000.00');
    assert.equal(before.totals.openingCash, '49000.00');
    assert.ok(before.validations.some((item: any) => item.code === 'CASH_FLOW_UNCLASSIFIED'), 'Activo fijo y deuda sin regla.');
    const configuration = await call(() => reporting.getConfiguration(as(f.ownerId))) as any;
    const investing = configuration.lines.find((item: any) => item.lineKey === 'INVESTING_ASSETS');
    const financing = configuration.lines.find((item: any) => item.lineKey === 'FINANCING_DEBT');
    await call(async () => reporting.createCashFlowRule(as(f.ownerId, { reportLineId: investing.id, accountId: await accountId('15') })));
    await call(async () => reporting.createCashFlowRule(as(f.ownerId, { reportLineId: financing.id, accountId: await accountId('24') })));
    const after = await statement('CASH_FLOW', april);
    assert.deepEqual(after.validations, []);
    assert.deepEqual([after.totals.operating, after.totals.investing, after.totals.financing, after.totals.net],
      ['3000.00', '-10000.00', '20000.00', '13000.00']);
    const drill = await call(() => reporting.getLineAccounts(as(f.ownerId, {}, { statement: 'CASH_FLOW', lineId: investing.id }, april))) as any;
    assert.deepEqual(drill.accounts.map((item: any) => [item.accountCode, item.amounts.current]), [['1500', '-10000.00']]);
    // La regla por tipo de operación + cuenta gana a la de clase.
    const thirdParties = configuration.lines.find((item: any) => item.lineKey === 'OPERATING_THIRD_PARTIES');
    await call(async () => reporting.createCashFlowRule(as(f.ownerId, { reportLineId: thirdParties.id,
      operationType: 'MANUAL_JOURNAL', accountId: await accountId('4990') })));
    const specific = await statement('CASH_FLOW', april);
    assert.equal(specific.rows.find((item: any) => item.lineKey === 'OPERATING_THIRD_PARTIES').amounts.current, '3000.00');
    assert.equal(specific.rows.find((item: any) => item.lineKey === 'OPERATING_INCOME').amounts.current, '0.00');
  });

  await t.test('9. cambios en el patrimonio cuadran con el estado de situación', async () => {
    const report = await statement('EQUITY_CHANGES', april);
    assert.deepEqual(report.validations, []);
    assert.equal(report.totals.closing, report.totals.balanceSheetEquity);
    const opening = report.rows.find((item: any) => item.key === 'OPENING');
    assert.equal(opening.amounts.TOTAL, '49000.00', 'Capital 50 000 + 1 000 − 2 000.');
    assert.equal(report.rows.find((item: any) => item.key === 'RESULT').amounts.TOTAL, '2199.20');
  });

  await t.test('10. mapeos evolucionan sin tocar códigos; la clase se respeta', async () => {
    await q(`UPDATE roles SET permissions=permissions || ARRAY['accounting.view','accounting.period.manage','branches.view-all']
      WHERE tenant_id=$1 AND id=(SELECT role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2)`,
    [f.tenantId, f.officerId]);
    const execute = (handler: RequestHandler, req: Request) => call(() => new Promise<any>((resolve, reject) => {
      const response = { set() { return this; }, status() { return this; }, json: resolve } as unknown as Response;
      void handler(req, response, reject);
    }));
    const created = await call(() => reporting.createReportLine(as(f.ownerId, { statement: 'BALANCE_SHEET', lineKey: 'FIXED_ASSETS_NET',
      label: 'Activo fijo neto', section: 'ASSET', sortOrder: 5 }))) as any;
    const aprilBefore = await statement('BALANCE_SHEET', { to: april.to });
    await rejects(call(async () => reporting.mapAccount(as(f.ownerId, { statement: 'BALANCE_SHEET',
      accountId: await accountId('15'), reportLineId: created.id }))), 'REPORT_MAPPING_GOVERNED');
    const future = (await q('SELECT ($1::date+1)::text AS first, ($1::date+2)::text AS second', [today])).rows[0];
    const preview = await execute(mappingPreview, as(f.ownerId, {}, {}, { on: today }));
    const posting = new Set((await q('SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND allows_posting',
      [f.tenantId])).rows.map(item => item.id));
    const entries = preview.accounts.filter((account: { id: string }) => posting.has(account.id))
      .map((account: { id: string; code: string; before: string; accountType: string }) => ({
        accountId: account.id,
        lineId: ['1500', '1590'].includes(account.code) ? created.id : account.before ||
          preview.lines.find((line: { section: string }) => line.section === account.accountType).id
      }));
    const propose = (effectiveOn: string, baseVersion: string | null, mapping: typeof entries) =>
      execute(governancePropose, as(f.ownerId, { kind: 'MAP', effectiveOn, reason: 'Clasificación sintética de activos',
        payload: { baseVersion, entries: mapping } }));
    const approve = (id: string, actor = f.officerId) => execute(governanceReview,
      as(actor, { status: 'APPROVED', reason: 'Revisión contable independiente' }, { kind: 'MAP', id }));
    const asset = await accountId('1500');
    const liability = await lineOfAccount('BALANCE_SHEET', '21');
    await rejects(propose(future.first, preview.version, entries.map((item: { accountId: string; lineId: string }) =>
      item.accountId === asset ? { ...item, lineId: liability.id } : item)), 'REPORT_GOVERNANCE_MAPPING_INVALID');
    const version = await propose(future.first, preview.version, entries);
    await rejects(approve(version.id, f.ownerId), 'REPORT_GOVERNANCE_INDEPENDENT_DECISION');
    assert.equal((await approve(version.id)).status, 'APPROVED');
    const report = await statement('BALANCE_SHEET', { to: future.first });
    assert.equal(row(report, 'Activo fijo neto').amounts.current, '9500.00');
    assert.equal(report.totals.current.difference, '0.00');
    await rejects(q(`UPDATE accounting_report_lines SET section='LIABILITY' WHERE id=$1`, [created.id]), 'ACCOUNTING_REPORT_LINE_IMMUTABLE');
    const subaccount = await accountId('1590');
    const branchLine = await lineOfAccount('BALANCE_SHEET', '16');
    const next = await propose(future.second, version.id, entries.map((item: { accountId: string; lineId: string }) =>
      item.accountId === subaccount ? { ...item, lineId: branchLine.id } : item));
    assert.equal((await approve(next.id)).status, 'APPROVED');
    const moved = await statement('BALANCE_SHEET', { to: future.second });
    assert.equal(row(moved, 'Activo fijo neto').amounts.current, '10000.00');
    assert.equal(moved.totals.current.difference, '0.00');
    const aprilAfter = await statement('BALANCE_SHEET', { to: april.to });
    assert.deepEqual(aprilAfter.rows, aprilBefore.rows);
    assert.deepEqual(aprilAfter.totals, aprilBefore.totals);
  });

  await t.test('11. libros, auxiliar de cartera y exportación', async () => {
    const daily = await statement('JOURNAL', april);
    assert.ok(daily.rows.some((item: any) => item.entryStatus === 'REVERSED'), 'El diario muestra el original reversado.');
    assert.equal(daily.pageTotals.debit, daily.pageTotals.credit);
    const ledger = await statement('GENERAL_LEDGER', { ...april, accountId: await accountId('1101') });
    assert.equal(ledger.openingBalance, '49000.00');
    assert.equal(ledger.rows[ledger.rows.length - 1].runningBalance, '62000.00');
    await rejects(statement('GENERAL_LEDGER', april), 'FINANCIAL_REPORT_ACCOUNT_REQUIRED');
    const subledger = await statement('PORTFOLIO_SUBLEDGER', { to: april.to });
    assert.deepEqual(subledger.validations.filter((item: any) => item.severity === 'ERROR'), []);
    const xlsx = await call(() => reporting.exportStatement(as(f.ownerId, {}, { statement: 'BALANCE_SHEET' }, { to: april.to, format: 'xlsx' }))) as any;
    assert.equal(xlsx.buffer.subarray(0, 2).toString(), 'PK');
    const pdf = await call(() => reporting.exportStatement(as(f.ownerId, {}, { statement: 'INCOME_STATEMENT' }, { ...april, format: 'pdf' }))) as any;
    assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');
    const audited = (await q(`SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'`, [f.tenantId])).rows[0].n;
    assert.equal(audited, 2);
  });
});
