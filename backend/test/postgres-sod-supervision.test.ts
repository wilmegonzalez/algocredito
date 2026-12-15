import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import { fakeRequest, note, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * Supervisión SoD (C-07, fase 3): solo observa. Se hacen operaciones reales de cada control —gastos, conciliación,
 * cierres, cierre anual, cobros, desembolsos, nómina y Caja— con personas distintas o la misma, y el informe debe decir
 * exactamente quién hizo cada paso. HTTP real, PostgreSQL desechable y rol runtime sin BYPASSRLS.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: supervisión de segregación de funciones (C-07, fase 3)', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { accountingRouter } = await import('../src/modules/accounting/accounting.routes.js');
  const { accountingCloseRouter } = await import('../src/modules/accounting-close/accounting-close.routes.js');
  const { sodSupervisionRouter } = await import('../src/modules/sod-supervision/sod-supervision.routes.js');
  const { AUTOMATIC_LOAN_APPROVAL_REASONS } = await import('../src/modules/sod-supervision/sod-supervision.repository.js');
  const operations = await import('../src/modules/accounting/operational-accounting.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const cashService = await import('../src/modules/cash/cash.service.js');
  const { recordExplicitAccountingEvent } = await import('../src/modules/accounting/accounting-ledger.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture; let g: CashFixture; let north: string;
  const closerId = randomUUID();
  const CLOSER = 'ZZCerradorSoD';
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 186);
    f = await seedCashTenant(setup, { label: 'SoD A' });
    g = await seedCashTenant(setup, { label: 'SoD B' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(`INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
      SELECT tenant_id, 'NORTE', 'SucursalNorteSoD', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
    [f.branchId])).rows[0].id;
    await setup.query(`INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'integration-test')`,
      [closerId, CLOSER, `zzsod-${closerId.slice(0, 8)}`, `zzsod-${closerId.slice(0, 8)}@example.test`]);
    await setup.query(`INSERT INTO memberships (tenant_id, user_id, role, role_id)
      SELECT tenant_id, $2, role, role_id FROM memberships WHERE tenant_id = $1 AND user_id = $3`, [f.tenantId, closerId, f.officerId]);
    await setup.query(`UPDATE organizations SET require_identity_document_for_disbursement = false,
        require_signed_contract_for_disbursement = false, require_signed_contract_copy_for_disbursement = false
      WHERE id = ANY($1::uuid[])`, [[f.tenantId, g.tenantId]]);
    for (const fixture of [f, g]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(`INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
        SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`, [fixture.tenantId]);
    }
  } finally { setup.release(); }

  const q = (fixture: CashFixture, sql: string, values: unknown[] = []) => withTenant(fixture.tenantId, (client) => client.query(sql, values));
  const accountId = async (code: string) => (await q(f, 'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2',
    [f.tenantId, code])).rows[0].id as string;
  const today = (await q(f, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const day = (offset: number) => new Date(Date.parse(`${today}T12:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const Y = Number(today.slice(0, 4)) - 1;
  const everywhere = { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [f.branchId, north], branches: [] };
  const one = { mode: 'BRANCH', branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId], branches: [] };

  // --- Peticiones a servicios con una identidad concreta. ---------------------------------------------------------
  const request = (userId: string, permissions: string[], body: unknown = {}, params: Record<string, string> = {}, key?: string): Request => ({
    query: {}, params, body, headers: {}, get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
    auth: { userId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleId: randomUUID(), roleCode: permissions.includes('*') ? 'OWNER' : 'CUSTOM', roleName: 'Prueba', permissions, authVersion: 1,
      requiresPasswordChange: false, email: 'sod@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'test' } },
    branchContext: { ...everywhere, mode: 'BRANCH', branchId: f.branchId }
  }) as unknown as Request;
  const invoke = async (handler: any, req: Request) => {
    let status = 200; let body: any; let failure: unknown;
    const res = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as unknown as Response;
    await runWithBranchContext((req as any).branchContext, () => handler(req, res, (error?: unknown) => { failure = error; }));
    if (failure) throw failure;
    return { status, body };
  };
  const inBranch = <T>(work: () => Promise<T>) => runWithBranchContext(everywhere as never, work);
  const OWNER = ['*'];
  const PAYER = ['accounting.view', 'accounting.journal.create', 'accounting.journal.post'];
  const PREPARER = ['accounting.view', 'accounting.journal.create'];

  // --- Servidor HTTP con la identidad de cada prueba. ------------------------------------------------------------------
  const ALL_VIEWS = ['audit.view', 'accounting.view', 'payments.view', 'loans.view', 'payroll.view', 'cash.view'];
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: any }> = {
    setup: { tenantId: f.tenantId, userId: f.ownerId, permissions: ['accounting.year_close', 'accounting.mappings.manage', 'accounting.view'], branchContext: everywhere },
    closer: { tenantId: f.tenantId, userId: closerId, permissions: ['accounting.view', 'accounting.period.manage', 'accounting.period.reopen', 'accounting.year_close'], branchContext: everywhere },
    reopener: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.period.manage', 'accounting.period.reopen'], branchContext: everywhere },
    reconciler: { tenantId: f.tenantId, userId: closerId, permissions: ['accounting.view', 'accounting.journal.create', 'accounting.journal.post', 'accounting.period.manage'], branchContext: everywhere },
    opener: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['accounting.view', 'accounting.journal.create'], branchContext: everywhere },
    auditor: { tenantId: f.tenantId, userId: f.officerId, permissions: ALL_VIEWS, branchContext: everywhere },
    auditorNoPayments: { tenantId: f.tenantId, userId: f.officerId, permissions: ALL_VIEWS.filter((p) => p !== 'payments.view'), branchContext: everywhere },
    auditorOnly: { tenantId: f.tenantId, userId: f.officerId, permissions: ['audit.view'], branchContext: everywhere },
    viewerNoAudit: { tenantId: f.tenantId, userId: f.officerId, permissions: ALL_VIEWS.filter((p) => p !== 'audit.view'), branchContext: everywhere },
    auditorBranch: { tenantId: f.tenantId, userId: f.officerId, permissions: ALL_VIEWS, branchContext: one },
    auditorPortfolio: { tenantId: f.tenantId, userId: f.officerId, permissions: [...ALL_VIEWS, 'portfolio.assigned'], branchContext: everywhere },
    otherTenant: { tenantId: g.tenantId, userId: g.ownerId, permissions: ['*'], branchContext: { ...g.branchContext, canViewAll: true } }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actor = actors[String(req.get('x-test-actor'))];
    Object.assign(req, { auth: { ...actor, membershipId: randomUUID(), role: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleCode: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM' }, branchContext: actor.branchContext });
    runWithBranchContext(actor.branchContext, next);
  });
  app.use('/api', accountingRouter, accountingCloseRouter, sodSupervisionRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-test-actor': actor, 'Idempotency-Key': randomUUID() },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) });
    const text = await response.text();
    return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  const ok = (out: { status: number; text: string }, what: string) => assert.ok(out.status >= 200 && out.status < 300, `${what}: ${out.status} ${out.text.slice(0, 240)}`);
  t.after(async () => {
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    try {
      await purgeAsOwner(pool, [f.tenantId, g.tenantId], [f, g].flatMap((x) => [x.ownerId, x.officerId, x.cashierId]).concat(closerId));
    } finally { await pool.end(); }
  });

  // ===================== Operaciones reales =====================
  const expected = new Map<string, { control: string; classification: string }>();

  // C-07c y C-07d: cierres, reaperturas y cierre anual.
  const periodOf = async (date: string) => {
    const found = (await q(f, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND $2::date BETWEEN period_start AND period_end`, [f.tenantId, date])).rows[0];
    if (found) return found.id as string;
    return (await withTenant(f.tenantId, (client) => client.query(`SELECT period_id AS id FROM accounting_period_for_date_124($1, $2::date)`, [f.tenantId, date]))).rows[0].id as string;
  };
  const service = (body: unknown, params: Record<string, string> = {}, actor = f.ownerId) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    value.query = {}; value.get = (name: string) => name.toLowerCase() === 'idempotency-key' ? randomUUID() : undefined;
    return value as Request;
  };
  const draft = await runWithBranchContext(f.branchContext, async () => journal.createManualEntry(service({
    branchId: f.branchId, accountingDate: `${Y}-03-10`, description: 'Ingreso SoD',
    lines: [{ accountId: await accountId('1101'), debit: '500', credit: '0' }, { accountId: await accountId('4990'), debit: '0', credit: '500' }]
  })));
  await runWithBranchContext(f.branchContext, () => journal.postManualEntry(service({}, { manualEntryId: draft.id }, f.officerId)));
  ok(await call('setup', 'PUT', '/accounting/year-end/settings', { resultAccountId: await accountId('3400'), retainedEarningsAccountId: await accountId('3300') }), 'cuentas de cierre');
  const march = await periodOf(`${Y}-03-10`);
  ok(await call('closer', 'POST', `/accounting/periods/${march}/close`, { reason: 'Cierre de marzo SoD' }), 'cierre de marzo');
  const december = await periodOf(`${Y}-12-31`);
  ok(await call('closer', 'POST', `/accounting/periods/${december}/soft-close`, { reason: 'Cierre blando SoD' }), 'cierre blando');
  const yearClose = await call('closer', 'POST', '/accounting/year-end/closes', { fiscalYear: Y, reason: 'Cierre anual SoD' });
  ok(yearClose, 'cierre anual');
  ok(await call('closer', 'POST', `/accounting/year-end/closes/${yearClose.json.id}/reverse`, { reason: 'Reverso anual SoD' }), 'reverso anual');
  expected.set(yearClose.json.id, { control: 'C07D', classification: 'SAME_PERSON' });
  const current = await periodOf(today);
  ok(await call('closer', 'POST', `/accounting/periods/${current}/soft-close`, { reason: 'Cierre blando actual' }), 'cierre blando actual');
  ok(await call('closer', 'POST', `/accounting/periods/${current}/soft-reopen`, { reason: 'Deshacer cierre blando' }), 'reapertura blanda');
  ok(await call('closer', 'POST', `/accounting/periods/${current}/close`, { reason: 'Cierre del mes actual' }), 'cierre actual');
  ok(await call('reopener', 'POST', `/accounting/periods/${current}/reopen`, { reason: 'Reapertura por otra persona' }), 'reapertura por otra persona');
  const transitions = (await q(f, `SELECT id, previous_status, next_status FROM accounting_period_transitions
     WHERE tenant_id=$1 AND period_id=$2 ORDER BY created_at`, [f.tenantId, current])).rows;
  const softReopen = transitions.find((row) => row.previous_status === 'SOFT_CLOSED' && row.next_status === 'OPEN');
  const hardReopen = transitions.find((row) => row.previous_status === 'CLOSED' && row.next_status === 'REOPENED');
  assert.ok(softReopen && hardReopen, JSON.stringify(transitions));
  expected.set(softReopen.id, { control: 'C07C', classification: 'SAME_PERSON' });
  expected.set(hardReopen.id, { control: 'C07C', classification: 'SEPARATED' });

  // C-07b: conciliaciones sin movimientos a fechas pasadas (la de hoy recibirá los gastos).
  const bank = await call('setup', 'POST', '/accounting/bank-accounts', { branchId: f.branchId, name: 'Banco SoD', currency: 'DOP', glAccountId: await accountId('1120') });
  ok(bank, 'banco');
  const reconSame = await call('reconciler', 'POST', '/accounting/bank-reconciliations', { bankAccountId: bank.json.id, statementDate: day(-3), statementBalance: '0.00' });
  ok(reconSame, 'conciliación propia');
  ok(await call('reconciler', 'POST', `/accounting/bank-reconciliations/${reconSame.json.id}/close`), 'cierre de la propia');
  expected.set(reconSame.json.id, { control: 'C07B', classification: 'SAME_PERSON' });
  const reconSplit = await call('opener', 'POST', '/accounting/bank-reconciliations', { bankAccountId: bank.json.id, statementDate: day(-2), statementBalance: '0.00' });
  ok(reconSplit, 'conciliación abierta por otra persona');
  ok(await call('reconciler', 'POST', `/accounting/bank-reconciliations/${reconSplit.json.id}/close`), 'cierre por otra persona');
  expected.set(reconSplit.json.id, { control: 'C07B', classification: 'SEPARATED' });

  // C-07a: gastos. Ya pagado por banco; pendiente pagado por la misma persona; pendiente pagado por otra.
  const expenseBody = async (description: string, extra: Record<string, unknown>) => ({
    branchId: f.branchId, businessDate: today, currency: 'DOP', description, expenseAccountId: await accountId('5300'),
    baseAmount: '100.00', taxAmount: '0.00', withholdingAmount: '0.00', idempotencyKey: randomUUID(), ...extra
  });
  const direct = await inBranch(async () => operations.createExpense(request(f.officerId, PAYER, await expenseBody('=HYPERLINK("x") gasto SoD directo', { paidFromBankAccountId: bank.json.id }))));
  expected.set(direct.id, { control: 'C07A', classification: 'SAME_PERSON' });
  const pendingOwn = await inBranch(async () => operations.createExpense(request(f.officerId, PAYER, await expenseBody('Gasto SoD propio', { payableAccountId: await accountId('2100') }))));
  const paidOwn = await inBranch(() => operations.payExpenseFromBank(request(f.officerId, PAYER, { bankAccountId: bank.json.id, businessDate: today, idempotencyKey: randomUUID() }, { expenseId: pendingOwn.id })));
  expected.set(paidOwn.id, { control: 'C07A', classification: 'SAME_PERSON' });
  const pendingSplit = await inBranch(async () => operations.createExpense(request(f.cashierId, PREPARER, await expenseBody('Gasto SoD separado', { payableAccountId: await accountId('2100') }))));
  const paidSplit = await inBranch(() => operations.payExpenseFromBank(request(f.officerId, PAYER, { bankAccountId: bank.json.id, businessDate: today, idempotencyKey: randomUUID() }, { expenseId: pendingSplit.id })));
  expected.set(paidSplit.id, { control: 'C07A', classification: 'SEPARATED' });

  // C-07f y C-07e: préstamos desembolsados y cobros anulados.
  const clientId = randomUUID();
  await q(f, `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
      approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
    VALUES ($1,$2,'Cliente','SoD','8095550113',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
  [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
  /** Préstamo listo con la aprobación que deja el flujo real (fila de decisión con el mismo formato). */
  const readyLoan = async (number: string, approver: string | null, reason: string | null, approvedBy: string | null = approver ?? f.ownerId) => {
    const id = randomUUID();
    await q(f, `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
        installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
        approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,$3,$4,'DOP',1000,24,4,'MONTHLY',((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
        0,1000,'READY_FOR_DISBURSEMENT',$5,CURRENT_TIMESTAMP,$6,'[]'::jsonb,$7,'{}'::jsonb,'{}'::jsonb,$8,$8)`,
    [id, f.tenantId, clientId, number, f.ownerId, approvedBy, f.policyVersionId, f.branchId]);
    if (approver && reason) {
      await q(f, `INSERT INTO loan_approval_decisions (tenant_id, loan_id, terms_revision, policy_version_id, decision, approver_user_id, approver_role_code, reason)
        SELECT $1, $2, terms_revision, $3, 'APPROVE', $4, 'CUSTOM', $5 FROM loans WHERE id = $2`, [f.tenantId, id, f.policyVersionId, approver, reason]);
    }
    return id;
  };
  const disburse = async (loanId: string, userId: string) => {
    const out = await invoke(postLoanDisbursement, request(userId, userId === f.ownerId ? OWNER : ['loans.view', 'loans.disburse'],
      { expectedLoanId: loanId, reason: 'Desembolso SoD', method: 'TRANSFER' }, { id: loanId }, randomUUID()));
    assert.equal(out.status, 201, JSON.stringify(out.body));
    const row = (await q(f, `SELECT id FROM loan_disbursements WHERE tenant_id=$1 AND loan_id=$2`, [f.tenantId, loanId])).rows[0];
    await q(f, `UPDATE loans SET total_payable = c.total, total_interest = c.interest
      FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active) c
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, loanId]);
    return row.id as string;
  };
  const loanSame = await readyLoan('SOD-MISMA', f.officerId, 'Revisión completa');
  expected.set(await disburse(loanSame, f.officerId), { control: 'C07F', classification: 'SAME_PERSON' });
  const loanSplit = await readyLoan('SOD-SEPARADA', f.officerId, 'Revisión completa');
  expected.set(await disburse(loanSplit, f.ownerId), { control: 'C07F', classification: 'SEPARATED' });
  const loanAuto = await readyLoan('SOD-AUTOMATICA', f.ownerId, AUTOMATIC_LOAN_APPROVAL_REASONS[0]);
  const autoDisbursement = await disburse(loanAuto, f.ownerId);
  expected.set(autoDisbursement, { control: 'C07F', classification: 'SEPARATED' });
  // Historia antigua: listo para desembolsar sin decisión de aprobación ni aprobador registrados.
  const loanLegacy = await readyLoan('SOD-SINEVIDENCIA', null, null, null);
  expected.set(await disburse(loanLegacy, f.ownerId), { control: 'C07F', classification: 'INSUFFICIENT' });
  const pay = async (userId: string) => {
    const out = await invoke(postPayments, request(userId, userId === f.ownerId ? OWNER : ['payments.view', 'payments.create', 'loans.view'],
      { loanId: loanSplit, amount: 100, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
        collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: `TRX-${randomUUID().slice(0, 8)}` }));
    assert.ok([200, 201].includes(out.status), JSON.stringify(out.body));
    return (out.body.id ?? out.body.payment?.id) as string;
  };
  const voidPayment = async (paymentId: string, userId: string) => {
    const out = await invoke(postPaymentVoid, request(userId, userId === f.ownerId ? OWNER : ['payments.view', 'payments.void', 'loans.view'],
      { reason: 'Anulación SoD' }, { id: paymentId }, randomUUID()));
    assert.equal(out.status, 200, JSON.stringify(out.body));
  };
  const paymentSame = await pay(f.ownerId); await voidPayment(paymentSame, f.ownerId);
  expected.set(paymentSame, { control: 'C07E', classification: 'SAME_PERSON' });
  const paymentSplit = await pay(f.ownerId); await voidPayment(paymentSplit, f.officerId);
  expected.set(paymentSplit, { control: 'C07E', classification: 'SEPARATED' });

  // C-07h: nómina calculada, aprobada y pagada; una sin quién la calculó.
  await q(f, `INSERT INTO accounting_account_roles (tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
    VALUES ($1,NULL,'PAYROLL_NET_PAYABLE','DOP',$2,'Pago de prueba',$3)`, [f.tenantId, await accountId('2100'), f.ownerId]);
  let payrollDay = 0;
  const payroll = async (calculatedBy: string | null, approvedBy: string) => (payrollDay -= 1, await q(f, `INSERT INTO payroll_periods
      (tenant_id,code,name,starts_on,ends_on,pay_date,pay_frequency,currency,status,branch_id,employee_count,total_gross,total_net,
       calculated_at,calculated_by,approved_at,approved_by,created_by)
    VALUES ($1,$2,'Nómina SoD',$3::date,$3::date,$3::date,'MONTHLY','DOP','APPROVED',$4,1,50,50,now(),$5,now(),$6,$6) RETURNING id`,
  [f.tenantId, `NOM-SOD-${randomUUID().slice(0, 6)}`, day(payrollDay), f.branchId, calculatedBy, approvedBy])).rows[0].id as string;
  const payrollSame = await payroll(f.officerId, f.officerId);
  const salaryExpense = await accountId('5300'); const salaryPayable = await accountId('2100');
  await withTenant(f.tenantId, (client) => recordExplicitAccountingEvent(client, {
    tenantId: f.tenantId, operationType: 'PAYROLL_ACCRUAL', sourceType: 'payroll_period', sourceId: payrollSame, branchId: f.branchId,
    currency: 'DOP', amount: '50.00', operationalDate: today, description: 'Devengo SoD', actorId: f.ownerId,
    lines: [{ accountId: salaryExpense, direction: 'DEBIT', amount: '50.00' }, { accountId: salaryPayable, direction: 'CREDIT', amount: '50.00' }]
  }));
  await inBranch(() => operations.payPayrollFromBank(request(f.ownerId, OWNER, { bankAccountId: bank.json.id, businessDate: today, idempotencyKey: randomUUID() }, { periodId: payrollSame })));
  expected.set(payrollSame, { control: 'C07H', classification: 'SAME_PERSON' });
  expected.set(await payroll(f.cashierId, f.ownerId), { control: 'C07H', classification: 'SEPARATED' });
  // Una nómina aprobada sin quién la calculó no puede existir: la base lo exige (payroll_periods CHECK).
  await assert.rejects(payroll(null, f.ownerId));

  // C-07i: Caja. El responsable registra; revierte otra persona, o él mismo.
  const registerId = randomUUID();
  await q(f, `INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency) VALUES($1,$2,$3,'SODCAJA','SODCAJA','DOP')`, [registerId, f.tenantId, f.branchId]);
  const sessionId = await runWithBranchContext(f.branchContext, () => withTenant(f.tenantId, async (client) => {
    const session = await cashRepository.openSession(client, {
      tenantId: f.tenantId, branchId: f.branchId, registerId, actorId: f.ownerId, responsibleUserId: f.cashierId, currency: f.currency,
      operationalDate: today, openingAmount: 20000, idempotencyKey: randomUUID(), sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
    });
    await denominations.recordDenominationMovements(client, {
      tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: registerId, cashSessionId: session.id, cashierUserId: f.cashierId, currency: f.currency,
      direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(), operationalDate: today, actorId: f.ownerId, lines: [note(f, '2000.00', 10)]
    });
    return session.id as string;
  }));
  const teller = ['cash.view', 'cash.sessions.operate', 'cash.movements.create', 'cash.movements.reverse'];
  const movement = async () => (await runWithBranchContext(f.branchContext, () => cashService.addMovement(fakeRequest(f, f.cashierId,
    { role: 'CUSTOM', permissions: teller, params: { sessionId }, body: { movementType: 'OTHER', direction: 'INFLOW', category: 'Prueba SoD', amount: 100,
      reason: 'Efectivo SoD', evidenceUrls: [], denominationLines: [note(f, '100.00', 1)], idempotencyKey: randomUUID() } })))) as { id: string };
  const reverse = (movementId: string, userId: string) => runWithBranchContext(f.branchContext, () => cashService.reverseMovement(fakeRequest(f, userId,
    { role: 'CUSTOM', permissions: userId === f.cashierId ? teller : ['cash.view', 'cash.sessions.review', 'cash.movements.reverse'],
      params: { sessionId, movementId }, body: { reason: 'Reverso SoD' } })));
  const cashSame = await movement(); await reverse(cashSame.id, f.cashierId);
  expected.set(cashSame.id, { control: 'C07I', classification: 'SAME_PERSON' });
  const cashSplit = await movement(); await reverse(cashSplit.id, f.officerId);
  expected.set(cashSplit.id, { control: 'C07I', classification: 'SEPARATED' });

  // ===================== Informe =====================
  const range = `from=${day(-370 + 5) < `${Y}-01-01` ? `${Y}-01-01` : day(-365)}&to=${today}`;
  type Row = { control: string; operationId: string; classification: string; note: string; reference: string; branchName: string | null;
    steps: Array<{ step: string; actors: Array<{ id: string; name: string | null }> }> };
  const all = async (actor: string, extra = '') => {
    const rows: Row[] = []; let page = 1; let total = 0;
    for (;;) {
      const out = await call(actor, 'GET', `/sod-supervision?${range}&limit=100&page=${page}${extra}`);
      ok(out, `informe ${actor}`);
      total = out.json.total; rows.push(...out.json.rows);
      if (rows.length >= total || !out.json.rows.length) return { rows, total, body: out.json };
      page += 1;
    }
  };
  const fingerprint = () => runWithBranchContext(everywhere as never, () => withTenant(f.tenantId, async (client) => {
    const prints: Record<string, string> = {};
    for (const table of ['accounting_operational_expenses', 'accounting_operational_expense_payments', 'accounting_bank_reconciliations',
      'accounting_periods', 'accounting_period_transitions', 'accounting_fiscal_year_closes', 'accounting_journal_entries', 'payments',
      'loan_disbursements', 'loans', 'payroll_periods', 'cash_movements', 'audit_logs']) {
      const exportEvidence = table === 'audit_logs'
        ? "AND (action='REPORT_EXPORTED' AND metadata->>'reportCode'='SOD_SUPERVISION') IS NOT TRUE" : '';
      prints[table] = (await client.query(`SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS p
        FROM ${table} t WHERE tenant_id = $1 ${exportEvidence}`, [f.tenantId])).rows[0].p;
    }
    return prints;
  }));
  const before = await fingerprint();

  await t.test('exactitud: cada operación real aparece con su control y su resultado', async () => {
    const { rows, total, body } = await all('auditor');
    assert.equal(rows.length, total);
    assert.deepEqual(body.omitted, []);
    for (const [id, want] of expected) {
      const row = rows.find((item) => item.operationId === id);
      assert.ok(row, `falta ${want.control} ${id}`);
      assert.equal(row.control, want.control, id);
      assert.equal(row.classification, want.classification, `${want.control} ${id} ${JSON.stringify(row.steps)}`);
    }
    const auto = rows.find((row) => row.operationId === autoDisbursement)!;
    assert.equal(auto.note, 'AUTOMATIC_APPROVAL');
    const yearRow = rows.find((row) => row.operationId === yearClose.json.id)!;
    assert.deepEqual(yearRow.steps.map((item) => item.actors.map((actor) => actor.name)), [[CLOSER], [CLOSER]]);
    // El resumen cuenta lo mismo que la lista.
    const summed = (body.summary as Array<{ count: number }>).reduce((sum, item) => sum + item.count, 0);
    assert.equal(summed, total);
  });

  await t.test('filtros: resultado, persona, búsqueda, sucursal y controles', async () => {
    const same = await all('auditor', '&classification=SAME_PERSON');
    assert.ok(same.rows.length > 0 && same.rows.every((row) => row.classification === 'SAME_PERSON'));
    const byCloser = await all('auditor', `&actorId=${closerId}`);
    assert.ok(byCloser.rows.length > 0 && byCloser.rows.every((row) => row.steps.some((item) => item.actors.some((actor) => actor.id === closerId))));
    const search = await all('auditor', '&search=SOD-MISMA');
    assert.deepEqual(search.rows.map((row) => row.reference), ['SOD-MISMA']);
    const wildcard = await all('auditor', '&search=%25');
    assert.equal(wildcard.rows.length, 0, 'un comodín se busca como texto');
    const north_ = await all('auditor', `&branchId=${north}`);
    assert.equal(north_.rows.length, 0);
    const onlyCash = await all('auditor', '&controls=C07I');
    assert.ok(onlyCash.rows.length >= 2 && onlyCash.rows.every((row) => row.control === 'C07I'));
    // Opciones de filtro: personas y sucursales de esta empresa, sin actores técnicos; la exportación no las lleva.
    const options = (await call('auditor', 'GET', `/sod-supervision?${range}&limit=1`)).json.options as {
      actors: Array<{ id: string; name: string }>; branches: Array<{ id: string; name: string }>;
    };
    assert.ok(options.actors.some((actor) => actor.id === closerId));
    assert.ok(options.branches.some((branch) => branch.id === north));
    const { SYSTEM_ACTOR_IDS } = await import('../src/shared/system-actors.js');
    assert.ok(!options.actors.some((actor) => (SYSTEM_ACTOR_IDS as readonly string[]).includes(actor.id)));
  });

  await t.test('paginación: páginas sin repetidos y total estable, también fuera de rango', async () => {
    const full = await all('auditor');
    const seen: string[] = [];
    for (let page = 1; page <= Math.ceil(full.total / 3); page += 1) {
      const out = await call('auditor', 'GET', `/sod-supervision?${range}&limit=3&page=${page}`);
      assert.equal(out.json.total, full.total);
      seen.push(...out.json.rows.map((row: Row) => `${row.control}:${row.operationId}`));
    }
    assert.equal(new Set(seen).size, full.total);
    const beyond = await call('auditor', 'GET', `/sod-supervision?${range}&limit=3&page=999`);
    assert.equal(beyond.json.total, full.total);
    assert.deepEqual(beyond.json.rows, []);
  });

  await t.test('autorización: sin auditoría, con alcance parcial o de cartera, no; sin un dominio, ese control no sale', async () => {
    assert.equal((await call('viewerNoAudit', 'GET', `/sod-supervision?${range}`)).status, 403);
    const branch = await call('auditorBranch', 'GET', `/sod-supervision?${range}`);
    assert.equal(branch.status, 403); assert.equal(branch.json.code, 'SOD_COMPANY_SCOPE_REQUIRED');
    const portfolio = await call('auditorPortfolio', 'GET', `/sod-supervision?${range}`);
    assert.equal(portfolio.status, 403); assert.equal(portfolio.json.code, 'SOD_PORTFOLIO_SCOPE');
    for (const actor of ['viewerNoAudit', 'auditorBranch', 'auditorPortfolio']) {
      assert.equal((await call(actor, 'GET', `/sod-supervision/export?${range}`)).status, 403, `${actor} exporta`);
    }
    const noPayments = await all('auditorNoPayments');
    assert.deepEqual(noPayments.body.omitted, ['C07E']);
    assert.ok(!noPayments.rows.some((row) => row.control === 'C07E'));
    assert.ok(!(await call('auditorNoPayments', 'GET', `/sod-supervision?${range}&controls=C07E`)).json.rows.length);
    const only = await all('auditorOnly');
    assert.equal(only.total, 0); assert.equal(only.body.omitted.length, 8);
  });

  await t.test('manipulación: parámetros de alcance ignorados, desconocidos o fechas inválidas rechazados', async () => {
    const forged = await call('auditorBranch', 'GET', `/sod-supervision?${range}&mode=ALL&canViewAll=true`);
    assert.ok([400, 403].includes(forged.status));
    assert.equal((await call('auditor', 'GET', `/sod-supervision?${range}&tenantId=${g.tenantId}`)).status, 400);
    assert.equal((await call('auditor', 'GET', `/sod-supervision?from=${today}&to=${day(-1)}`)).status, 400);
    assert.equal((await call('auditor', 'GET', `/sod-supervision?from=${Y - 1}-01-01&to=${today}`)).status, 400);
    assert.equal((await call('auditor', 'GET', `/sod-supervision?from=${Y}-02-31&to=${today}`)).status, 400);
    assert.equal((await call('auditor', 'GET', `/sod-supervision?${range}&controls=C07G`)).status, 400);
  });

  await t.test('aislamiento: otra empresa no ve operaciones ni nombres de esta', async () => {
    const other = await call('otherTenant', 'GET', `/sod-supervision?${range}&limit=100`);
    ok(other, 'otra empresa');
    assert.equal(other.json.total, 0);
    assert.ok(!other.text.includes(CLOSER));
    assert.ok(!other.json.options.actors.some((actor: { id: string }) => actor.id === closerId));
    assert.ok(!other.json.options.branches.some((branch: { id: string }) => branch.id === north));
    for (const id of expected.keys()) assert.ok(!other.text.includes(id));
  });

  await t.test('exportación: todo el resultado filtrado, sin fórmulas y con nombres', async () => {
    const csv = await call('auditor', 'GET', `/sod-supervision/export?${range}`);
    ok(csv, 'exportación');
    const lines = csv.text.trim().split('\n');
    assert.equal(lines.length - 1, (await all('auditor')).total);
    assert.ok(csv.text.includes(CLOSER));
    const formula = lines.find((line) => line.includes('HYPERLINK'))!;
    assert.ok(formula && !/;=HYPERLINK|^=HYPERLINK/.test(formula), formula);
    const { rows } = await withTenant(f.tenantId, client => client.query(
      `SELECT metadata->>'format' AS format, (metadata->>'rowCount')::int AS "rowCount"
         FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED' AND metadata->>'reportCode'='SOD_SUPERVISION'`,
      [f.tenantId]));
    assert.deepEqual(rows, [{ format: 'CSV', rowCount: lines.length - 1 }]);
  });

  await t.test('solo lectura: consultar y exportar no cambia nada guardado', async () => {
    assert.deepEqual(await fingerprint(), before);
  });

  /**
   * Volumen (opcional, SOD_PERF_ROWS): copias sintéticas de cobros y movimientos de Caja, cargadas como
   * superusuario con los disparadores en pausa SOLO en este clúster desechable, para medir lectura; no son operaciones.
   */
  await t.test('rendimiento con volumen', { skip: !process.env.SOD_PERF_ROWS || !process.env.SECURITY_SWEEP_ADMIN_URL }, async () => {
    const rows = Number(process.env.SOD_PERF_ROWS);
    const pg = (await import('pg')).default;
    const admin = new pg.Client({ connectionString: process.env.SECURITY_SWEEP_ADMIN_URL });
    await admin.connect();
    try {
      await admin.query(`SET session_replication_role = replica`);
      const copy = async (table: string, templateId: string, overrides: string, count: number) => admin.query(
        `INSERT INTO ${table} SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(src) || ${overrides})).*
           FROM ${table} src, generate_series(1, $2) g WHERE src.id = $1`, [templateId, count]);
      // Cobros: uno de cada cien anulado, como en una cartera real; el resto confirmados (también se recorren).
      await copy('payments', paymentSplit, `jsonb_build_object('id', gen_random_uuid(), 'receipt_number', 'PERF-' || g,
        'idempotency_key', gen_random_uuid(), 'status', CASE WHEN g % 100 = 0 THEN 'VOIDED' ELSE 'CONFIRMED' END,
        'voided_at', CASE WHEN g % 100 = 0 THEN now() - (g % 300) * interval '1 day' END,
        'voided_by', CASE WHEN g % 100 = 0 THEN src.voided_by END, 'void_reason', CASE WHEN g % 100 = 0 THEN 'Volumen' END)`, rows);
      await copy('cash_movements', cashSplit.id, `jsonb_build_object('id', gen_random_uuid(), 'idempotency_key', gen_random_uuid(),
        'sequence_code', 'PERF-' || g, 'reversed_at', now() - (g % 300) * interval '1 day')`, Math.floor(rows / 4));
      await admin.query(`SET session_replication_role = origin`);
      await admin.query('ANALYZE payments; ANALYZE cash_movements');
    } finally { await admin.end(); }
    const timings: number[] = [];
    let total = 0;
    for (let index = 0; index < 12; index += 1) {
      const started = performance.now();
      const out = await call('auditor', 'GET', `/sod-supervision?${range}&limit=25&page=${1 + (index % 3)}`);
      timings.push(performance.now() - started);
      ok(out, 'informe con volumen'); total = out.json.total;
    }
    timings.sort((a, b) => a - b);
    const started = performance.now();
    const exported = await call('auditor', 'GET', `/sod-supervision/export?${range}`);
    const exportMs = performance.now() - started;
    console.log(`SOD-PERF filas=${rows} resultado=${total} p50=${timings[6].toFixed(0)}ms p95=${timings[11].toFixed(0)}ms export=${exported.status} ${exportMs.toFixed(0)}ms`);
    assert.ok(timings[11] < 5_000, `p95 ${timings[11]}ms`);
    assert.ok([200, 422].includes(exported.status));
  });

  await t.test('los motivos de aprobación automática siguen escritos así en el alta de préstamos', async () => {
    const source = readFileSync(new URL('../src/modules/loans/loans.service.ts', import.meta.url), 'utf8');
    for (const reason of AUTOMATIC_LOAN_APPROVAL_REASONS) assert.ok(source.includes(`'${reason}'`), reason);
  });

});
