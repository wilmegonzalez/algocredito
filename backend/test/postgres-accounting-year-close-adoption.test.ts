import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, Response } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { useCashRecognition } from './helpers/accounting-policy.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

/**
 * Cierre anual, adopción, conciliación, auditoría, retención y salud (144)
 * contra PostgreSQL real, con tres empresas:
 *
 *   F  cierre del ejercicio Y (año anterior) con dos sucursales: bloqueadores,
 *      cierre, estado de resultados sin el cierre, ejercicio cerrado a hechos
 *      nuevos, reapertura excepcional, reversión y nuevo cierre, soportes;
 *   G  empresa con historia sin asientos (cobros y desembolso sin cuenta):
 *      adopción por saldos de apertura con maker-checker, detección de
 *      cambios, hechos sustituidos, cierre de período, conciliación, salud y
 *      retención;
 *   H  reconstrucción histórica: integridad que bloquea, lote detenido por un
 *      mapeo faltante y reanudado.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: cierre anual, adopción, conciliación y retención (144)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const close = await import('../src/modules/accounting-close/accounting-close.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');
  const reporting = await import('../src/modules/financial-reporting/financial-reporting.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;
  let g: CashFixture;
  let h: CashFixture;
  let branchB: string;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 144);
    f = await seedCashTenant(setup, { label: 'CierreAnual' });
    g = await seedCashTenant(setup, { label: 'Apertura' });
    h = await seedCashTenant(setup, { label: 'Reconstruccion' });
    for (const fixture of [f, g, h]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
         SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`,
        [fixture.tenantId]);
    }
    await setup.query(
      `UPDATE organizations SET cash_module_enabled = false, require_identity_document_for_disbursement = false,
              require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
        WHERE id = ANY($1::uuid[])`, [[f.tenantId, g.tenantId, h.tenantId]]);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    branchB = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'SUC-B', 'Sucursal B', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    // G y H: historia de cartera en base de efectivo, sin cuenta de banco: nada se asienta.
    for (const fixture of [g, h]) {
      await useCashRecognition(setup, fixture.tenantId, fixture.ownerId);
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(
        `UPDATE accounting_account_roles SET status = 'INACTIVE', disabled_by = $2, disabled_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND role_code = 'PAYMENT_BANK_CONTROL' AND status = 'ACTIVE'`,
        [fixture.tenantId, fixture.ownerId]);
      await setup.query(
        `UPDATE accounting_operation_mappings SET status = 'INACTIVE', disabled_by = $2, disabled_at = CURRENT_TIMESTAMP
          WHERE tenant_id = $1 AND operation_type IN ('LOAN_DISBURSEMENT', 'LOAN_PAYMENT_BANK') AND status = 'ACTIVE'`,
        [fixture.tenantId, fixture.ownerId]);
    }
  } finally {
    setup.release();
  }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, g, h]) await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])',
        [[f, g, h].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId])]);
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  // --- Peticiones ------------------------------------------------------------------
  const as = (fixture: CashFixture, userId: string, body: unknown = {}, params: Record<string, string> = {},
    query: Record<string, unknown> = {}, key?: string) => {
    const request = fakeRequest(fixture, userId, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    request.query = query;
    request.branchContext = fixture === f ? { ...f.branchContext, allowedBranchIds: [f.branchId, branchB] } : fixture.branchContext;
    request.get = (name: string) => (name.toLowerCase() === 'idempotency-key' ? key : undefined);
    return request as Request;
  };
  const call = <T>(fixture: CashFixture, work: () => Promise<T>) => withBranch(fixture, work);
  const handlerRequest = (fixture: CashFixture, userId: string, body: Record<string, unknown>,
    params: Record<string, string> = {}, idempotencyKey?: string): Request => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? idempotencyKey : undefined,
    auth: {
      userId, tenantId: fixture.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: 'OWNER',
      roleId: randomUUID(), roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'], authVersion: 1,
      requiresPasswordChange: false, email: 'owner@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'integration-test' }
    },
    branchContext: { ...fixture.branchContext, mode: 'BRANCH', branchId: fixture.branchId }
  }) as unknown as Request;
  async function invoke(handler: (req: Request, res: Response, next: (error?: unknown) => void) => Promise<void> | void, req: Request) {
    let status = 200;
    let body: any;
    let nextError: unknown;
    const res = {
      status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; }
    } as unknown as Response;
    await handler(req, res, (error?: unknown) => { nextError = error; });
    if (nextError) throw nextError;
    return { status, body };
  }
  const q = (fixture: CashFixture, sql: string, params: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, params));
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(promise, (error: any) => error?.code === code || String(error?.message).startsWith(code), `esperaba ${code}`);
  const accountId = async (fixture: CashFixture, code: string) =>
    (await q(fixture, `SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2`, [fixture.tenantId, code])).rows[0].id as string;
  const today = (await q(f, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const Y = Number(today.slice(0, 4)) - 1;

  async function entry(date: string, lines: Array<{ code: string; debit?: string; credit?: string }>, branchId = f.branchId,
    type: 'MANUAL' | 'OPENING_BALANCE' = 'MANUAL') {
    const draft = await call(f, async () => journal.createManualEntry(as(f, f.ownerId, {
      entryType: type, branchId, accountingDate: date, description: `Asiento ${date}`,
      lines: await Promise.all(lines.map(async (line) => ({ accountId: await accountId(f, line.code), debit: line.debit ?? '0', credit: line.credit ?? '0' })))
    }, {}, {}, randomUUID()))) as any;
    return call(f, () => journal.postManualEntry(as(f, f.officerId, {}, { manualEntryId: draft.id }))) as Promise<any>;
  }
  const period = async (fixture: CashFixture, date: string) => (await q(fixture,
    `SELECT id, status FROM accounting_periods WHERE tenant_id=$1 AND $2::date BETWEEN period_start AND period_end`,
    [fixture.tenantId, date])).rows[0] as { id: string; status: string } | undefined;
  const balance = async (fixture: CashFixture, code: string, to: string | null = null, branchId: string | null = null) => (await q(fixture,
    `SELECT coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END),0)::numeric(18,2)::text AS b
       FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
       JOIN accounting_chart_of_accounts a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
      WHERE l.tenant_id=$1 AND a.code=$2 AND e.entry_kind='POSTING' AND ($3::date IS NULL OR e.operational_date <= $3::date)
        AND ($4::uuid IS NULL OR l.branch_id = $4::uuid)`,
    [fixture.tenantId, code, to, branchId])).rows[0].b as string;
  const entryLines = async (fixture: CashFixture, entryId: string) => (await q(fixture,
    `SELECT l.direction || ' ' || a.code || ' ' || l.amount::text || ' ' || (CASE WHEN l.branch_id = $3 THEN 'A' ELSE 'B' END) AS line
       FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
      WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY 1`, [fixture.tenantId, entryId, fixture.branchId])).rows.map((row: any) => row.line);

  // --- Cartera heredada ---------------------------------------------------------------
  async function seedLoan(fixture: CashFixture, principal: number) {
    const clientId = randomUUID();
    await q(fixture,
      `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
         approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,'Ana','Heredia','8095550100',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
      [clientId, fixture.tenantId, fixture.ownerId, fixture.policyVersionId, fixture.branchId]);
    const loanId = randomUUID();
    await q(fixture,
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate, installment_count,
         frequency, planned_first_payment_date, total_interest, total_payable, status, created_by, approved_at, approved_by,
         charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',$5,24,4,'MONTHLY',((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
         0,$5,'READY_FOR_DISBURSEMENT',$6,CURRENT_TIMESTAMP,$6,'[]'::jsonb,$7,'{}'::jsonb,'{}'::jsonb,$8,$8)`,
      [loanId, fixture.tenantId, clientId, `PG-ADOP-${randomUUID().slice(0, 6)}`, principal, fixture.ownerId,
        fixture.policyVersionId, fixture.branchId]);
    const result = await invoke(postLoanDisbursement, handlerRequest(fixture, fixture.ownerId, {
      expectedLoanId: loanId, reason: 'Desembolso histórico', method: 'TRANSFER'
    }, { id: loanId }, randomUUID()));
    assert.equal(result.status, 201, JSON.stringify(result.body));
    await q(fixture, `UPDATE loans SET total_payable = c.total, total_interest = c.interest
       FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments
              WHERE tenant_id=$1 AND loan_id=$2 AND is_active) c WHERE tenant_id=$1 AND id=$2`, [fixture.tenantId, loanId]);
    return { loanId, disbursementId: result.body.id as string };
  }
  async function pay(fixture: CashFixture, loanId: string, amount: number) {
    const key = randomUUID();
    const result = await invoke(postPayments, handlerRequest(fixture, fixture.ownerId, {
      loanId, amount, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
      collectorIsRecorder: true, idempotencyKey: key, reference: `TRX-${key.slice(0, 8)}`
    }));
    assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    return (result.body.id ?? result.body.payment?.id) as string;
  }
  const outstanding = async (fixture: CashFixture, loanId: string) => (await q(fixture,
    `SELECT (l.principal - coalesce((SELECT sum(a.principal_amount) FROM payment_allocations a JOIN payments p
        ON p.tenant_id=a.tenant_id AND p.id=a.payment_id WHERE p.tenant_id=l.tenant_id AND p.loan_id=l.id AND p.status='CONFIRMED'),0))
        ::numeric(18,2)::text AS o FROM loans l WHERE l.tenant_id=$1 AND l.id=$2`, [fixture.tenantId, loanId])).rows[0].o as string;
  const reactivateBank = async (fixture: CashFixture) => q(fixture,
    `INSERT INTO accounting_account_roles (tenant_id, role_code, currency, account_id, change_reason, created_by)
     SELECT $1, 'PAYMENT_BANK_CONTROL', 'DOP', id, 'Banco configurado tras la adopción', $2
       FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='1120'`, [fixture.tenantId, fixture.ownerId])
    .then(() => q(fixture,
      `INSERT INTO accounting_operation_mappings (tenant_id, operation_type, currency, debit_account_id, credit_account_id, change_reason, created_by)
       SELECT $1, regla.operation_type, 'DOP', debe.id, haber.id, 'Banco configurado tras la adopción', $2
         FROM (VALUES ('LOAN_DISBURSEMENT', '1200', '1120'), ('LOAN_PAYMENT_BANK', '1120', '1200')) AS regla(operation_type, debit_code, credit_code)
         JOIN accounting_chart_of_accounts debe ON debe.tenant_id = $1 AND debe.code = regla.debit_code
         JOIN accounting_chart_of_accounts haber ON haber.tenant_id = $1 AND haber.code = regla.credit_code`,
      [fixture.tenantId, fixture.ownerId]));

  // =================================================================================
  // F. Cierre anual.
  // =================================================================================
  let closeId: string;
  let closingEntryId: string;
  let transferEntryId: string;

  await t.test('F0. ejercicio Y con asientos en dos sucursales', async () => {
    await entry(`${Y}-02-10`, [{ code: '1101', debit: '50000' }, { code: '3100', credit: '50000' }], f.branchId, 'OPENING_BALANCE');
    await entry(`${Y}-03-10`, [{ code: '5300', debit: '2000' }, { code: '1101', credit: '2000' }]);
    await entry(`${Y}-04-05`, [{ code: '1101', debit: '3000' }, { code: '4990', credit: '3000' }]);
    await entry(`${Y}-04-11`, [{ code: '5300', debit: '300' }, { code: '2320', credit: '300' }], branchB);
  });

  await t.test('F1. cuentas de cierre: solo hojas de patrimonio', async () => {
    await rejects(call(f, async () => close.putYearEndSettings(as(f, f.ownerId, {
      resultAccountId: await accountId(f, '1101'), retainedEarningsAccountId: await accountId(f, '3300')
    }))), 'ACCOUNTING_YEAR_END_ACCOUNT_INVALID');
    const saved = await call(f, async () => close.putYearEndSettings(as(f, f.ownerId, {
      resultAccountId: await accountId(f, '3400'), retainedEarningsAccountId: await accountId(f, '3300')
    }))) as any;
    assert.equal(saved.resultAccountId, await accountId(f, '3400'));
  });

  await t.test('F2. vista previa con bloqueadores; el año en curso no cierra', async () => {
    const preview = await call(f, () => close.previewYearClose(as(f, f.ownerId, {}, {}, { fiscalYear: String(Y) }))) as any;
    assert.equal(preview.canClose, false);
    const codes = preview.blockers.map((item: any) => item.code);
    assert.ok(codes.includes('PERIODS_NOT_CLOSED'), codes.join());
    assert.ok(codes.includes('LAST_PERIOD_NOT_SOFT_CLOSED'), codes.join());
    assert.deepEqual([preview.incomeTotal, preview.expenseTotal, preview.result], ['3000.00', '2300.00', '700.00']);
    assert.equal(preview.transferDate, `${Y + 1}-01-01`);
    // El período de diciembre y el de traslado existen aunque no tuvieran movimiento.
    assert.equal((await period(f, `${Y}-12-31`))!.status, 'OPEN');
    assert.equal((await period(f, `${Y + 1}-01-01`))!.status, 'OPEN');
    const current = await call(f, () => close.previewYearClose(as(f, f.ownerId, {}, {}, { fiscalYear: String(Y + 1) }))) as any;
    assert.ok(current.blockers.some((item: any) => item.code === 'FISCAL_YEAR_NOT_ENDED'));
    await rejects(call(f, () => close.closeFiscalYear(as(f, f.ownerId, { fiscalYear: Y, reason: 'Cierre anticipado del ejercicio' }))),
      'ACCOUNTING_YEAR_CLOSE_BLOCKED');
    assert.equal((await q(f, `SELECT count(*)::int AS n FROM accounting_fiscal_year_closes WHERE tenant_id=$1`, [f.tenantId])).rows[0].n, 0);
  });

  await t.test('F3. cierre: resultados a cero por sucursal, traslado al ejercicio siguiente', async () => {
    for (const month of ['02', '03', '04']) {
      const target = (await period(f, `${Y}-${month}-01`))!;
      await call(f, () => accounting.closePeriod(as(f, f.ownerId, { reason: `Cierre de ${month}/${Y}` }, { periodId: target.id })));
    }
    const december = (await period(f, `${Y}-12-31`))!;
    await call(f, () => journal.softClosePeriod(as(f, f.ownerId, { reason: 'Revisión del cierre anual' }, { periodId: december.id })));
    const preview = await call(f, () => close.previewYearClose(as(f, f.ownerId, {}, {}, { fiscalYear: String(Y) }))) as any;
    assert.deepEqual(preview.blockers, []);
    const closed = await call(f, () => close.closeFiscalYear(as(f, f.ownerId, { fiscalYear: Y, reason: 'Cierre anual aprobado por la gerencia' }))) as any;
    closeId = closed.id;
    closingEntryId = closed.closingEntryId;
    transferEntryId = closed.transferEntryId;
    assert.equal(closed.result, '700.00');
    assert.deepEqual(await entryLines(f, closingEntryId), [
      'CREDIT 3400 1000.00 A', 'CREDIT 5300 2000.00 A', 'CREDIT 5300 300.00 B', 'DEBIT 3400 300.00 B', 'DEBIT 4990 3000.00 A'
    ]);
    assert.deepEqual(await entryLines(f, transferEntryId), [
      'CREDIT 3300 1000.00 A', 'CREDIT 3400 300.00 B', 'DEBIT 3300 300.00 B', 'DEBIT 3400 1000.00 A'
    ]);
    const meta = (await q(f, `SELECT entry_type, source_module, source_type, operational_date::text AS d FROM accounting_journal_entries
      WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY operational_date`, [f.tenantId, [closingEntryId, transferEntryId]])).rows;
    assert.deepEqual(meta.map((row: any) => [row.entry_type, row.source_module, row.source_type, row.d]), [
      ['CLOSING', 'ACCOUNTING', 'accounting_year_close', `${Y}-12-31`],
      ['CLOSING', 'ACCOUNTING', 'accounting_year_close', `${Y + 1}-01-01`]
    ]);
    for (const code of ['4990', '5300']) assert.equal(await balance(f, code, `${Y}-12-31`), '0.00', code);
    assert.equal(await balance(f, '3400', `${Y}-12-31`), '-700.00');
    assert.equal(await balance(f, '3400'), '0.00');
    assert.equal(await balance(f, '3300'), '-700.00');
  });

  await t.test('F4. estados financieros: el resultado no desaparece y el balance cuadra', async () => {
    const statement = (name: string, query: Record<string, unknown>) =>
      call(f, () => reporting.getStatement(as(f, f.ownerId, {}, { statement: name }, query))) as Promise<any>;
    const income = await statement('INCOME_STATEMENT', { from: `${Y}-01-01`, to: `${Y}-12-31` });
    assert.deepEqual(income.totals.current, { income: '3000.00', expense: '2300.00', result: '700.00' });
    for (const to of [`${Y}-12-31`, `${Y + 1}-01-31`]) {
      const sheet = await statement('BALANCE_SHEET', { to });
      assert.equal(sheet.totals.current.difference, '0.00', to);
      const sheetB = await statement('BALANCE_SHEET', { to, branchId: branchB });
      assert.equal(sheetB.totals.current.difference, '0.00', `sucursal B ${to}`);
    }
  });

  await t.test('F5. ejercicio cerrado: ni asientos, ni reaperturas intermedias, ni ediciones del cierre', async () => {
    // Un mes sin período todavía: el período nace abierto, pero el ejercicio está cerrado.
    await rejects(entry(`${Y}-07-15`, [{ code: '5300', debit: '10' }, { code: '1101', credit: '10' }]), 'ACCOUNTING_FISCAL_YEAR_CLOSED');
    const march = (await period(f, `${Y}-03-01`))!;
    await rejects(call(f, () => accounting.reopenPeriod(as(f, f.ownerId, { reason: 'Corrección de marzo' }, { periodId: march.id }))),
      'ACCOUNTING_FISCAL_YEAR_CLOSED');
    assert.equal((await period(f, `${Y}-03-01`))!.status, 'CLOSED');
    await rejects(q(f, `UPDATE accounting_fiscal_year_closes SET result_amount = 1 WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNTING_YEAR_CLOSE_IMMUTABLE');
    await rejects(q(f, `DELETE FROM accounting_fiscal_year_closes WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNTING_YEAR_CLOSE_IMMUTABLE');
    const again = await call(f, () => close.previewYearClose(as(f, f.ownerId, {}, {}, { fiscalYear: String(Y) }))) as any;
    assert.ok(again.blockers.some((item: any) => item.code === 'YEAR_ALREADY_CLOSED'));
  });

  await t.test('F6. reversión con enlace, nuevo cierre, período final cerrado y reapertura excepcional', async () => {
    const reversed = await call(f, () => close.reverseFiscalYearClose(as(f, f.ownerId, { reason: 'Ajuste de auditoría externa' }, { id: closeId }))) as any;
    assert.equal(reversed.status, 'REVERSED');
    const statuses = (await q(f, `SELECT status FROM accounting_journal_entries WHERE tenant_id=$1 AND id=ANY($2::uuid[])`,
      [f.tenantId, [closingEntryId, transferEntryId]])).rows.map((row: any) => row.status);
    assert.deepEqual(statuses, ['REVERSED', 'REVERSED']);
    assert.equal(await balance(f, '4990', `${Y}-12-31`), '-3000.00');
    assert.equal(await balance(f, '3300'), '0.00');
    // Con el cierre revertido el ejercicio vuelve a admitir un ajuste en el período en cierre blando.
    await entry(`${Y}-12-31`, [{ code: '5300', debit: '100' }, { code: '2320', credit: '100' }]);
    const second = await call(f, () => close.closeFiscalYear(as(f, f.ownerId, { fiscalYear: Y, reason: 'Cierre anual con el ajuste de auditoría' }))) as any;
    assert.equal(second.result, '600.00');
    assert.equal(await balance(f, '3300'), '-600.00');
    const december = (await period(f, `${Y}-12-31`))!;
    await call(f, () => accounting.closePeriod(as(f, f.ownerId, { reason: 'Cierre formal de diciembre' }, { periodId: december.id })));
    await rejects(call(f, () => close.reverseFiscalYearClose(as(f, f.ownerId, { reason: 'Revertir sin reabrir' }, { id: second.id }))),
      'ACCOUNTING_YEAR_CLOSE_PERIOD_CLOSED');
    // El período del último día sí se reabre (permiso excepcional + motivo + auditoría).
    await call(f, () => accounting.reopenPeriod(as(f, f.ownerId, { reason: 'Reapertura autorizada por el consejo' }, { periodId: december.id })));
    assert.equal((await period(f, `${Y}-12-31`))!.status, 'REOPENED');
    await rejects(entry(`${Y}-12-30`, [{ code: '5300', debit: '10' }, { code: '1101', credit: '10' }]), 'ACCOUNTING_FISCAL_YEAR_CLOSED');
    const audits = (await q(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNTING_FISCAL_YEAR%' ORDER BY created_at`,
      [f.tenantId])).rows.map((row: any) => row.action);
    assert.deepEqual(audits, ['ACCOUNTING_FISCAL_YEAR_CLOSED', 'ACCOUNTING_FISCAL_YEAR_CLOSE_REVERSED', 'ACCOUNTING_FISCAL_YEAR_CLOSED']);
    closingEntryId = second.closingEntryId;
  });

  await t.test('F7. auditoría del asiento y soporte documental de solo añadir', async () => {
    const support = { kind: 'MINUTES', reference: `ACTA-${Y}-01`, description: 'Acta de aprobación de estados financieros' };
    await call(f, () => close.addEntrySupport(as(f, f.ownerId, support, { entryId: closingEntryId })));
    const supports = await call(f, () => close.addEntrySupport(as(f, f.ownerId, support, { entryId: closingEntryId }))) as any[];
    assert.equal(supports.length, 1, 'El mismo soporte no se duplica.');
    const detail = await call(f, () => close.getEntryAudit(as(f, f.ownerId, {}, { entryId: closingEntryId }))) as any;
    assert.equal(detail.entry.id, closingEntryId);
    assert.equal(detail.entry.createdBy, f.ownerId);
    assert.ok(detail.entry.createdAt && detail.entry.postedAt && detail.entry.sourceId === detail.entry.sourceId);
    assert.equal(detail.entry.sourceType, 'accounting_year_close');
    assert.ok(detail.supports.some((item: any) => item.reference === `ACTA-${Y}-01`));
    assert.ok(detail.trail.some((item: any) => item.action === 'ACCOUNTING_FISCAL_YEAR_CLOSED'));
    await rejects(q(f, `UPDATE accounting_entry_supports SET description = 'otra' WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNTING_RECORD_APPEND_ONLY');
    await rejects(q(f, `DELETE FROM accounting_entry_supports WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNTING_RECORD_APPEND_ONLY');
    // Un asiento asentado sigue siendo inmutable.
    await rejects(q(f, `DELETE FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$2`, [f.tenantId, closingEntryId]), 'ACCOUNTING_');
    const violations = (await q(f, `SELECT accounting_closed_period_violations_144($1) AS n`, [f.tenantId])).rows[0].n;
    assert.equal(violations, 0);
  });

  // =================================================================================
  // G. Adopción por saldos de apertura.
  // =================================================================================
  let loanG: string;
  let paymentG: string;
  let latePaymentG: string;
  let adoptionId: string;

  await t.test('G0. historia sin asientos: desembolso y cobro sin cuenta de banco', async () => {
    loanG = (await seedLoan(g, 10_000)).loanId;
    paymentG = await pay(g, loanG, 3000);
    const events = (await q(g, `SELECT status FROM accounting_events WHERE tenant_id=$1 ORDER BY created_at`, [g.tenantId])).rows.map((row: any) => row.status);
    assert.deepEqual(events, ['UNMAPPED', 'UNMAPPED']);
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND entry_kind='POSTING'`,
      [g.tenantId])).rows[0].n, 0);
  });

  await t.test('G1. integridad por estrategia', async () => {
    const report = await call(g, () => close.checkIntegrity(as(g, g.ownerId, { strategy: 'OPENING_BALANCE_DATE', cutoverDate: today }))) as any;
    assert.equal(report.passed, true, JSON.stringify(report.blocking));
    assert.equal(report.checks.find((check: any) => check.code === 'UNPOSTED_EVENTS').count, 2);
    const future = await call(g, () => close.checkIntegrity(as(g, g.ownerId, { strategy: 'OPENING_BALANCE_DATE', cutoverDate: `${Y + 3}-01-01` }))) as any;
    assert.deepEqual(future.blocking, ['CUTOVER_IN_FUTURE']);
    const early = await call(g, () => close.checkIntegrity(as(g, g.ownerId, { strategy: 'OPENING_BALANCE_DATE', cutoverDate: `${Y}-01-31` }))) as any;
    assert.ok(early.blocking.includes('FACTS_AFTER_CUTOVER'), 'La cartera al corte no se reconstruye hacia atrás.');
  });

  await t.test('G2. preparar: lo derivado del subledger, lo declarado con evidencia, nunca cuentas controladas', async () => {
    const base = {
      strategy: 'OPENING_BALANCE_DATE', cutoverDate: today, openingOffsetAccountId: await accountId(g, '3300'),
      manualLines: [{ accountId: await accountId(g, '2400'), branchId: g.branchId, direction: 'CREDIT', amount: '5000',
        evidence: 'Préstamo bancario por pagar según estado de cuenta' }]
    };
    await assert.rejects(call(g, () => close.prepareAdoption(as(g, g.ownerId, { ...base, openingOffsetAccountId: undefined }))),
      (error: any) => error?.name === 'ZodError');
    await rejects(call(g, async () => close.prepareAdoption(as(g, g.ownerId, { ...base, manualLines: [
      { accountId: await accountId(g, '1120'), branchId: g.branchId, direction: 'DEBIT', amount: '100', evidence: 'Banco declarado a mano' }
    ] }))), 'ACCOUNTING_ADOPTION_LINE_INVALID');
    await rejects(call(g, async () => close.prepareAdoption(as(g, g.ownerId, { ...base, manualLines: [
      { accountId: await accountId(g, '4990'), branchId: g.branchId, direction: 'CREDIT', amount: '100', evidence: 'Ingreso inventado' }
    ] }))), 'ACCOUNTING_ADOPTION_LINE_INVALID');
    const prepared = await call(g, () => close.prepareAdoption(as(g, g.ownerId, base))) as any;
    adoptionId = prepared.id;
    assert.equal(prepared.status, 'DRAFT');
    const principal = await outstanding(g, loanG);
    const lines = prepared.lines.map((line: any) => [line.kind, line.direction, line.amount, line.component]);
    const offset = (Number(principal) - 5000).toFixed(2);
    assert.deepEqual(lines, [
      ['LOAN_POSITION', 'DEBIT', principal, 'ADOPTION_PRINCIPAL'],
      ['MANUAL', 'CREDIT', '5000.00', null],
      ['EQUITY_OFFSET', 'CREDIT', offset, null]
    ]);
    assert.equal(prepared.totals.debits, prepared.totals.credits);
    await rejects(q(g, `DELETE FROM accounting_adoption_lines WHERE tenant_id=$1`, [g.tenantId]), 'ACCOUNTING_ADOPTION_');
    await rejects(call(g, () => close.prepareAdoption(as(g, g.ownerId, base))), 'ACCOUNTING_ADOPTION_EXISTS');
  });

  await t.test('G3. maker-checker y detección de cambios antes de asentar', async () => {
    await rejects(call(g, () => close.approveAdoption(as(g, g.ownerId, {}, { id: adoptionId }))), 'ACCOUNTING_ADOPTION_SELF_APPROVAL');
    // Tampoco por SQL: la base exige otra persona.
    await assert.rejects(q(g, `UPDATE accounting_adoptions SET status='APPROVED', approved_by=prepared_by, approved_at=now() WHERE tenant_id=$1`,
      [g.tenantId]), (error: any) => error?.constraint === 'accounting_adoption_approval_144');
    latePaymentG = await pay(g, loanG, 500);
    await rejects(call(g, () => close.approveAdoption(as(g, g.officerId, {}, { id: adoptionId }))), 'ACCOUNTING_ADOPTION_STALE');
    assert.equal((await q(g, `SELECT status FROM accounting_adoptions WHERE id=$1`, [adoptionId])).rows[0].status, 'DRAFT');
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1`, [g.tenantId])).rows[0].n, 0);
    await call(g, () => close.cancelAdoption(as(g, g.ownerId, { reason: 'La cartera cambió: preparar de nuevo' }, { id: adoptionId })));
  });

  await t.test('G4. aprobar: apertura asentada, hechos sustituidos, cartera = mayor', async () => {
    const prepared = await call(g, async () => close.prepareAdoption(as(g, g.ownerId, {
      strategy: 'OPENING_BALANCE_DATE', cutoverDate: today, openingOffsetAccountId: await accountId(g, '3300'),
      manualLines: [{ accountId: await accountId(g, '2400'), branchId: g.branchId, direction: 'CREDIT', amount: '5000',
        evidence: 'Préstamo bancario por pagar según estado de cuenta' }], notes: 'Adopción al corte'
    }))) as any;
    adoptionId = prepared.id;
    const done = await call(g, () => close.approveAdoption(as(g, g.officerId, {}, { id: adoptionId }))) as any;
    assert.equal(done.status, 'COMPLETED');
    assert.equal(done.progress.supersededEvents, 3);
    const opening = (await q(g, `SELECT id, entry_type, source_module, operational_date::text AS d FROM accounting_journal_entries
      WHERE tenant_id=$1 AND source_type='accounting_adoption'`, [g.tenantId])).rows;
    assert.equal(opening.length, 1);
    assert.deepEqual([opening[0].entry_type, opening[0].source_module, opening[0].d], ['OPENING_BALANCE', 'ACCOUNTING', today]);
    const principal = await outstanding(g, loanG);
    assert.equal(await balance(g, '1200'), principal);
    const loanLine = (await q(g, `SELECT loan_id FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a ON a.id=l.account_id
      WHERE l.tenant_id=$1 AND l.entry_id=$2 AND a.code='1200'`, [g.tenantId, opening[0].id])).rows[0];
    assert.equal(loanLine.loan_id, loanG, 'La cartera de apertura lleva su préstamo.');
    const events = (await q(g, `SELECT status, count(*)::int AS n FROM accounting_events WHERE tenant_id=$1 GROUP BY status ORDER BY status`,
      [g.tenantId])).rows.map((row: any) => `${row.status}:${row.n}`);
    assert.deepEqual(events, ['CANCELED:3', 'POSTED:1']);
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM accounting_unmapped_operations WHERE tenant_id=$1 AND status='PENDING'`,
      [g.tenantId])).rows[0].n, 0);
    assert.equal((await q(g, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNTING_EVENT_SUPERSEDED_BY_ADOPTION'`,
      [g.tenantId])).rows[0].n, 3);
    await rejects(q(g, `UPDATE accounting_adoptions SET notes='editada' WHERE tenant_id=$1 AND id=$2`, [g.tenantId, adoptionId]), 'ACCOUNTING_ADOPTION_IMMUTABLE');
  });

  await t.test('G5. el período del corte cierra: los hechos sustituidos cuentan como cubiertos', async () => {
    const current = (await period(g, today))!;
    const preflight = await call(g, () => accounting.periodPreflight(as(g, g.ownerId, {}, { periodId: current.id }))) as any;
    const codes = preflight.blockers.map((item: any) => item.code);
    assert.ok(!codes.includes('MISSING_ACCOUNTING_EVENTS'), codes.join());
    assert.ok(!codes.includes('LOAN_RECONCILIATION_MISMATCH'), codes.join());
    assert.ok(!codes.includes('UNMAPPED_EVENTS'), codes.join());
  });

  await t.test('G6. un cobro anterior a la apertura no se anula; uno posterior se asienta normal', async () => {
    // Solo se anula el último cobro: el de 500, anterior a la apertura.
    await rejects(invoke(postPaymentVoid, handlerRequest(g, g.ownerId, { reason: 'Transferencia devuelta' }, { id: latePaymentG })),
      'ACCOUNTING_ADOPTION_SUPERSEDED_FACT');
    assert.equal((await q(g, `SELECT status FROM payments WHERE id=$1`, [latePaymentG])).rows[0].status, 'CONFIRMED',
      'La anulación entera se deshace: ni el cobro ni el calendario cambian.');
    await reactivateBank(g);
    await pay(g, loanG, 1000);
    assert.equal(await balance(g, '1200'), await outstanding(g, loanG));
  });

  await t.test('G7. tablero de conciliación y salud contable', async () => {
    const dashboard = await call(g, () => close.runReconciliation(as(g, g.ownerId))) as any;
    const status = Object.fromEntries(dashboard.sections.map((section: any) => [section.key, section.status]));
    for (const key of ['PORTFOLIO', 'CASH', 'UNBALANCED', 'EVENTS_WITHOUT_JOURNAL', 'JOURNALS_WITHOUT_SOURCE', 'CLOSED_PERIOD_VIOLATIONS']) {
      assert.equal(status[key], 'OK', `${key}: ${JSON.stringify(dashboard.sections.find((section: any) => section.key === key))}`);
    }
    // Sin cuentas de cierre anual configuradas la sección de mapeos avisa.
    assert.equal(status.MAPPINGS, 'WARNING');
    const latest = await call(g, () => close.latestReconciliation(as(g, g.ownerId))) as any;
    assert.equal(latest.id, dashboard.runId);
    await rejects(q(g, `DELETE FROM accounting_reconciliation_runs WHERE tenant_id=$1`, [g.tenantId]), 'ACCOUNTING_RECORD_APPEND_ONLY');
    const health = await call(g, () => close.getAccountingHealth(as(g, g.ownerId))) as any;
    const checks = Object.fromEntries(health.checks.map((check: any) => [check.key, check.status]));
    assert.deepEqual(checks, { CONFIGURATION: 'OK', SCHEMA: 'OK', LAST_POSTING: 'OK', UNMAPPED_EVENTS: 'OK', RECONCILIATION: 'WARNING', CLOSED_PERIOD_VIOLATIONS: 'OK' });
    assert.ok(health.lastPostingAt);
    // Vista de plataforma: empresa por empresa, sin saltarse la RLS.
    const platform = (await withTenant(g.tenantId, (client) => client.query(
      `SELECT * FROM accounting_platform_health_144()`))).rows[0];
    assert.equal(Number(platform.with_violations), 0);
  });

  await t.test('G8. retención: ningún soporte con hechos contables se borra', async () => {
    await rejects(q(g, `DELETE FROM payments WHERE tenant_id=$1 AND id=$2`, [g.tenantId, paymentG]), 'ACCOUNTING_RETENTION_REQUIRED');
    await rejects(q(g, `DELETE FROM loans WHERE tenant_id=$1 AND id=$2`, [g.tenantId, loanG]), 'ACCOUNTING_RETENTION_REQUIRED');
    // La depuración formal solo alcanza lo vencido: un cobro de hoy no.
    await rejects(withTenant(g.tenantId, async (client) => {
      await client.query(`SELECT set_config('app.retention_purge', 'on', true)`);
      return client.query(`DELETE FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [g.tenantId, paymentG]);
    }), 'ACCOUNTING_RETENTION_REQUIRED');
    await rejects(q(g, `DELETE FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNTING_ADOPTION%'`, [g.tenantId]), 'ACCOUNTING_RETENTION_REQUIRED');
    const retention = await call(g, () => close.getRetention(as(g, g.ownerId))) as any;
    assert.equal(retention.policy.retentionYears, 10);
    assert.ok(retention.classes.length >= 10 && retention.classes.every((item: any) => item.retentionYears >= 10));
    const payments = retention.classes.find((item: any) => item.tableName === 'payments');
    assert.ok(payments.records >= 3 && payments.oldestRetainedUntil);
    await call(g, () => close.putRetention(as(g, g.ownerId, { retentionYears: 12, legalBasis: 'Política interna: doce años' })));
    await rejects(call(g, () => close.putRetention(as(g, g.ownerId, { retentionYears: 11, legalBasis: 'Reducir el plazo' }))), 'ACCOUNTING_RETENTION_REQUIRED');
    await assert.rejects(call(g, () => close.putRetention(as(g, g.ownerId, { retentionYears: 9, legalBasis: 'Menos de diez años' }))),
      (error: any) => error?.name === 'ZodError');
    await rejects(q(g, `UPDATE accounting_retention_classes SET minimum_years = 5`), 'ACCOUNTING_');
  });

  // =================================================================================
  // H. Reconstrucción histórica.
  // =================================================================================
  let loanH: string;

  await t.test('H1. la integridad bloquea la reconstrucción de una historia incompleta', async () => {
    loanH = (await seedLoan(h, 8_000)).loanId;
    await pay(h, loanH, 2000);
    const ghostClient = randomUUID();
    await q(h, `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at, approval_status,
        status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,'Sin','Desembolso','8095550111',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
      [ghostClient, h.tenantId, h.ownerId, h.policyVersionId, h.branchId]);
    const ghost = randomUUID();
    await q(h, `INSERT INTO loans (id, tenant_id, client_id, loan_number, principal, annual_interest_rate, installment_count, frequency,
        disbursement_date, first_payment_date, planned_first_payment_date, total_interest, total_payable, status, created_by, currency,
        policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,$3,'PG-GHOST-H',500,12,2,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,500,'ACTIVE',$4,'DOP',$5,'{}','{}',$6,$6)`,
      [ghost, h.tenantId, ghostClient, h.ownerId, h.policyVersionId, h.branchId]);
    const report = await call(h, () => close.checkIntegrity(as(h, h.ownerId, { strategy: 'HISTORICAL_REPLAY', cutoverDate: today }))) as any;
    assert.ok(report.blocking.includes('DISBURSED_WITHOUT_RECORD'), report.blocking.join());
    await rejects(call(h, () => close.prepareAdoption(as(h, h.ownerId, { strategy: 'HISTORICAL_REPLAY', cutoverDate: today }))),
      'ACCOUNTING_ADOPTION_INTEGRITY_FAILED');
    // Un préstamo sin desembolso ni cobros no es todavía soporte contable: se puede retirar.
    await q(h, `DELETE FROM loans WHERE tenant_id=$1 AND id=$2`, [h.tenantId, ghost]);
    await q(h, `DELETE FROM clients WHERE tenant_id=$1 AND id=$2`, [h.tenantId, ghostClient]);
  });

  await t.test('H2. el lote se detiene en el primer hecho sin cuenta y se reanuda', async () => {
    const prepared = await call(h, () => close.prepareAdoption(as(h, h.ownerId, { strategy: 'HISTORICAL_REPLAY', cutoverDate: today }))) as any;
    assert.equal(prepared.totals.unpostedEvents, 2);
    assert.deepEqual(prepared.lines, []);
    const stopped = await call(h, () => close.approveAdoption(as(h, h.officerId, {}, { id: prepared.id }))) as any;
    assert.equal(stopped.status, 'APPROVED');
    assert.equal(stopped.progress.posted, 0);
    assert.ok(stopped.progress.lastError, JSON.stringify(stopped.progress));
    await reactivateBank(h);
    const done = await call(h, () => close.replayAdoption(as(h, h.officerId, {}, { id: prepared.id }))) as any;
    assert.equal(done.status, 'COMPLETED', JSON.stringify(done.progress));
    assert.equal(done.progress.posted, 2);
    assert.equal(await balance(h, '1200'), await outstanding(h, loanH));
    const events = (await q(h, `SELECT status FROM accounting_events WHERE tenant_id=$1`, [h.tenantId])).rows.map((row: any) => row.status);
    assert.deepEqual(events, ['POSTED', 'POSTED']);
    await rejects(call(h, () => close.replayAdoption(as(h, h.officerId, {}, { id: prepared.id }))), 'ACCOUNTING_ADOPTION_NOT_REPLAYABLE');
  });
});
