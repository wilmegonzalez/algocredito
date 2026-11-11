import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import pg from 'pg';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * C-07, segregación de funciones en gastos y bancos. Corre con el rol runtime real (sin BYPASSRLS).
 *
 * Corregido: registrar un gasto «ya pagado por banco» exigía solo `accounting.journal.create` (preparar), mientras
 * pagar ese mismo gasto después —por banco o por Caja— exige `accounting.journal.post`. Lo demás documenta el
 * comportamiento vigente que C-07 deja como decisión de negocio, para que un cambio de política se vea en la prueba.
 */
test('PostgreSQL C-07: preparar y pagar gastos; conciliación bancaria', { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const operations = await import('../src/modules/accounting/operational-accounting.service.js');
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL;
  const setupPool = admin ? new pg.Pool({ connectionString: admin }) : pool;
  const fixtures: CashFixture[] = [];
  let a: CashFixture; let b: CashFixture;
  const setup = await setupPool.connect();
  try {
    await assertSchemaIncludes(setup, 141);
    a = await seedCashTenant(setup, { label: 'C07A' }); fixtures.push(a);
    b = await seedCashTenant(setup, { label: 'C07B' }); fixtures.push(b);
  } finally { setup.release(); }
  t.after(async () => {
    try {
      await purgeAsOwner(pool, fixtures.map((x) => x.tenantId), fixtures.flatMap((x) => [x.ownerId, x.officerId, x.cashierId]));
    } finally { await pool.end(); if (setupPool !== pool) await setupPool.end(); }
  });

  const q = (f: CashFixture, sql: string, values: unknown[] = []) => withTenant(f.tenantId, (c) => c.query(sql, values));
  const req = (f: CashFixture, userId: string, permissions: string[], body: unknown = {}, params: Record<string, string> = {}) => {
    const value = fakeRequest(f, userId, { role: permissions.includes('*') ? 'OWNER' : 'CUSTOM', permissions, body, params }) as Request;
    (value as { query: unknown }).query = {};
    return value;
  };
  const call = <T>(f: CashFixture, action: () => Promise<T>) => withBranch(f, action);
  const account = async (f: CashFixture, code: string) =>
    (await q(f, 'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
  const date = (await q(a, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [a.tenantId])).rows[0].d as string;
  const OWNER = ['*'];
  const PREPARER = ['accounting.view', 'accounting.journal.create'];
  const PAYER = ['accounting.view', 'accounting.journal.create', 'accounting.journal.post'];
  const bank = async (f: CashFixture, name: string) => call(f, async () => operations.createBankAccount(req(f, f.ownerId, OWNER,
    { branchId: f.branchId, name, currency: 'DOP', glAccountId: await account(f, '1120') })));
  const aBank = await bank(a, 'Banco A');
  const bBank = await bank(b, 'Banco B');
  const expenseBody = async (f: CashFixture, extra: Record<string, unknown>) => ({
    branchId: f.branchId, businessDate: date, currency: 'DOP', description: 'Servicio de prueba C-07',
    expenseAccountId: await account(f, '5300'), baseAmount: '100.00', taxAmount: '0.00', withholdingAmount: '0.00',
    idempotencyKey: randomUUID(), ...extra
  });
  const counts = async (f: CashFixture) => (await q(f, `SELECT
      (SELECT count(*) FROM accounting_operational_expenses WHERE tenant_id=$1)::int AS expenses,
      (SELECT count(*) FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type LIKE 'operational_expense%')::int AS entries`,
  [f.tenantId])).rows[0] as { expenses: number; entries: number };
  const rejects = async (action: () => Promise<unknown>, code: string) =>
    assert.rejects(action, (error: { code?: string; status?: number }) => { assert.equal(error.code, code); return true; });

  await t.test('corregido: quien solo prepara no registra un gasto ya pagado por banco; nada queda escrito', async () => {
    const before = await counts(a);
    await rejects(() => call(a, async () => operations.createExpense(req(a, a.officerId, PREPARER,
      await expenseBody(a, { paidFromBankAccountId: aBank.id })))), 'ACCOUNTING_EXPENSE_PAYMENT_DENIED');
    assert.deepEqual(await counts(a), before);
  });

  await t.test('corregido: manipular la solicitud (banco y cuenta por pagar a la vez) tampoco paga', async () => {
    const before = await counts(a);
    await assert.rejects(() => call(a, async () => operations.createExpense(req(a, a.officerId, PREPARER,
      await expenseBody(a, { paidFromBankAccountId: aBank.id, payableAccountId: await account(a, '2100') })))));
    assert.deepEqual(await counts(a), before);
  });

  await t.test('sigue permitido: quien prepara registra el gasto pendiente; quien puede pagar lo registra pagado', async () => {
    const pending = await call(a, async () => operations.createExpense(req(a, a.officerId, PREPARER,
      await expenseBody(a, { payableAccountId: await account(a, '2100') }))));
    assert.equal(pending.status, 'PENDING');
    const paid = await call(a, async () => operations.createExpense(req(a, a.officerId, PAYER,
      await expenseBody(a, { paidFromBankAccountId: aBank.id }))));
    assert.equal(paid.status, 'PAID');
  });

  await t.test('otra empresa: su banco no sirve para pagar aquí y nada se escribe', async () => {
    const before = await counts(a);
    await assert.rejects(() => call(a, async () => operations.createExpense(req(a, a.ownerId, OWNER,
      await expenseBody(a, { paidFromBankAccountId: bBank.id })))));
    assert.deepEqual(await counts(a), before);
    assert.equal((await counts(b)).expenses, 0);
  });

  await t.test('otra sucursal: un usuario limitado no registra gastos fuera de su alcance', async () => {
    const other = (await q(a, `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
      SELECT tenant_id, 'C07N', 'Sucursal C07', currency, timezone, false, 'ACTIVE' FROM branches WHERE id=$1 RETURNING id`,
    [a.branchId])).rows[0].id as string;
    const limited = { ...a, branchContext: { ...a.branchContext, mode: 'BRANCH' as const, branchId: other, canViewAll: false, allowedBranchIds: [other] } };
    await assert.rejects(() => call(limited, async () => operations.createExpense(req(limited, a.officerId, PAYER,
      await expenseBody(a, { payableAccountId: await account(a, '2100') })))), (error: { status?: number }) => error.status === 403);
  });

  await t.test('concurrencia: dos pagos simultáneos del mismo gasto pagan una sola vez', async () => {
    const pending = await call(a, async () => operations.createExpense(req(a, a.officerId, PREPARER,
      await expenseBody(a, { payableAccountId: await account(a, '2100') }))));
    const pay = () => call(a, () => operations.payExpenseFromBank(req(a, a.ownerId, OWNER,
      { bankAccountId: aBank.id, businessDate: date, idempotencyKey: randomUUID() }, { expenseId: pending.id })));
    const results = await Promise.allSettled([pay(), pay(), pay()]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    for (const r of results) if (r.status === 'rejected') assert.equal((r.reason as { code: string }).code, 'ACCOUNTING_EXPENSE_ALREADY_PAID');
    const payments = (await q(a, `SELECT count(*)::int AS n FROM accounting_operational_expense_payments WHERE tenant_id=$1 AND expense_id=$2`,
      [a.tenantId, pending.id])).rows[0].n as number;
    assert.equal(payments, 1);
  });

  await t.test('vigente por decisión de negocio (C-07): una persona con ambos permisos prepara y paga su propio gasto', async () => {
    const own = await call(a, async () => operations.createExpense(req(a, a.officerId, PAYER,
      await expenseBody(a, { payableAccountId: await account(a, '2100') }))));
    const payment = await call(a, () => operations.payExpenseFromBank(req(a, a.officerId, PAYER,
      { bankAccountId: aBank.id, businessDate: date, idempotencyKey: randomUUID() }, { expenseId: own.id })));
    assert.equal(payment.expenseId, own.id);
  });

  await t.test('vigente por decisión de negocio (C-07): una persona abre y concilia; cerrar exige el saldo exacto', async () => {
    const recon = await call(a, () => operations.createBankReconciliation(req(a, a.officerId, PAYER,
      { bankAccountId: aBank.id, statementDate: date, statementBalance: '0.00' })));
    // El cierre no depende de quién: la base exige diferencia cero y todos los movimientos conciliados.
    await rejects(() => call(a, () => operations.closeBankReconciliation(req(a, a.officerId, [...PAYER, 'accounting.period.manage'],
      {}, { reconciliationId: recon.id }))), 'ACCOUNTING_BANK_RECONCILIATION_DIFFERENCE');
  });
});
