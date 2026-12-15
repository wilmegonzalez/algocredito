import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Request, Response, RequestHandler } from 'express';
import { pool, withTenant } from '../src/core/database/database.js';
import { fakeRequest, note, seedCashTenant, withBranch, physicalCashLines, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { useCashRecognition } from './helpers/accounting-policy.js';
import { moneyToMinor, minorToMoneyText } from '../src/shared/money.js';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';
import { readLoanAmortization } from '../src/modules/loans/loan-amortization.service.js';
import { amortizationQuerySchema } from '../src/modules/loans/loan-amortization.schemas.js';
import { currentTenantPolicy } from '../src/core/policies/tenant-policy.service.js';
import { postLoanDisbursement } from '../src/modules/loans/loans.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import * as cash from '../src/modules/cash/cash.service.js';
import * as accounting from '../src/modules/accounting/accounting.service.js';
import * as closing from '../src/modules/accounting-close/accounting-close.service.js';
import * as reporting from '../src/modules/financial-reporting/financial-reporting.service.js';
import * as operations from '../src/modules/accounting/operational-accounting.service.js';
import * as payroll from '../src/modules/payroll/payroll.service.js';
import * as vaults from '../src/modules/cash/cash-vault.repository.js';
import * as vaultService from '../src/modules/cash/cash-vault.service.js';
import * as vaultDay from '../src/modules/cash/cash-vault-day.service.js';
import * as officers from '../src/modules/cash/cash-officers.repository.js';
import * as deliveries from '../src/modules/cash/cash-fund-delivery.service.js';
import * as cashiers from '../src/modules/cash/cash-cashiers.repository.js';
import * as cashierService from '../src/modules/cash/cash-cashiers.service.js';
import { recordAllocatedAccountingEvent } from '../src/modules/accounting/accounting-ledger.service.js';

// This is a cross-domain test, not another financial engine. Fixtures seed only
// preconditions; disbursement, schedule, allocation, cash, receipt, posting,
// reversal, payroll approval and reporting all run their actual implementations.
test('PostgreSQL P0-4: hechos financieros hasta informes y compensación',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
    const fixtures: CashFixture[] = [];
    t.after(async () => {
      const client = await pool.connect();
      try {
        for (const f of fixtures) await purgeTenant(client, f.tenantId);
        await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
          [fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId])]);
      } finally { client.release(); await pool.end(); }
    });
    const q = (f: CashFixture, sql: string, values: unknown[] = []) =>
      withBranch(f, () => withTenant(f.tenantId, c => c.query(sql, values)));
    const run = <T>(f: CashFixture, work: () => Promise<T>) => withBranch(f, work);
    function req(f: CashFixture, body: unknown = {}, params: Record<string, string> = {},
      query: Record<string, unknown> = {}, key?: string, actor = f.ownerId) {
      const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
      value.query = query as Request['query'];
      value.headers = {};
      value.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
      return value;
    }
    async function invoke(handler: RequestHandler, request: Request) {
      let status = 200; let body: any; let error: unknown;
      await handler(request, { status(value: number) { status = value; return this; },
        json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
      if (error) throw error;
      return { status, body };
    }
    async function fixture(label: string) {
      const client = await pool.connect();
      try {
        const f = await seedCashTenant(client, { label: `P04 ${label}`, cashFunctions: true });
        fixtures.push(f);
        await useCashRecognition(client, f.tenantId, f.ownerId);
        await currentTenantPolicy(client, f.tenantId);
        await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
          SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
        // Explicit supported tenant policy, matching existing disbursement tests.
        await client.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
          require_signed_contract_for_disbursement=false,require_signed_contract_copy_for_disbursement=false
          WHERE id=$1`, [f.tenantId]);
        return f;
      } finally { client.release(); }
    }
    const today = async (f: CashFixture) => (await q(f, `SELECT
      (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
    const account = async (f: CashFixture, code: string) => (await q(f,
      'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
    const open = (f: CashFixture) => run(f, () => cash.openSession(req(f,
      { cashRegisterId: f.registerId, idempotencyKey: randomUUID() })));
    async function readyLoan(f: CashFixture, rate = 0, currency = 'DOP') {
      const customer = randomUUID(); const id = randomUUID();
      await q(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,
        reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,
        origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,'Fixture','Financiera','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
      [customer, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
      await q(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,
        total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,$4,200,$5,$6,2,'MONTHLY',
          ((now() AT TIME ZONE 'America/Santo_Domingo')::date+interval '1 month')::date,
          0,200,'READY_FOR_DISBURSEMENT',$7,$7,now(),$8,'{}',$9,$9)`,
      [id, f.tenantId, customer, `P04-${id.slice(0, 16)}`, currency, rate, f.ownerId, f.policyVersionId, f.branchId]);
      const firstDate = (await q(f, 'SELECT planned_first_payment_date::text AS d FROM loans WHERE id=$1', [id])).rows[0].d;
      const schedule = generateSchedule({ principal: 200, annualRate: rate, installments: 2, frequency: 'MONTHLY', firstPaymentDate: firstDate });
      const interest = schedule.reduce((sum, item) => sum + moneyToMinor(item.interestAmount), 0n);
      const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
      await q(f, 'UPDATE loans SET total_interest=$2,total_payable=$3 WHERE id=$1', [id, minorToMoneyText(interest), minorToMoneyText(total)]);
      return id;
    }
    async function disburse(f: CashFixture, id: string, key = randomUUID()) {
      const result = await run(f, () => invoke(postLoanDisbursement, req(f,
        { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso aislado P0-4' }, { id }, {}, key)));
      assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
      return result.body.id as string;
    }
    async function loan(f: CashFixture, rate = 0, currency = 'DOP') {
      const id = await readyLoan(f, rate, currency);
      const disbursementId = await disburse(f, id);
      return { id, disbursementId };
    }
    function body(id: string, amount: number, sessionId?: string, extra: Record<string, unknown> = {}) {
      return { loanId: id, amount, method: sessionId ? 'CASH' : 'TRANSFER',
        paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
        ...(sessionId ? { cashSessionId: sessionId } : { reference: 'P04-BANK' }),
        ...(sessionId && (extra.method ?? 'CASH') === 'CASH' ? { receivedDenominationLines: physicalCashLines(fixtures[0], amount) } : {}), ...extra };
    }
    const pay = (f: CashFixture, value: Record<string, unknown>) => run(f, () => invoke(postPayments, req(f, value)));
    const voidPay = (f: CashFixture, id: string) => run(f, () => invoke(postPaymentVoid,
      req(f, { reason: 'Compensación aislada P0-4' }, { id })));
    const close = (f: CashFixture, id: string, amount: number) => run(f, () => cash.submit(req(f,
      { declarations: [{ method: 'CASH', declaredAmount: amount, denominationLines: physicalCashLines(f, amount) }], idempotencyKey: randomUUID() }, { sessionId: id })));
    const expected = async (f: CashFixture, id: string) => {
      const detail = await run(f, () => cash.detail(req(f, {}, { sessionId: id })));
      return moneyToMinor(detail.summary.find(line => line.code === 'CASH')!.expectedAmount);
    };
    async function ledgerBalance(f: CashFixture, code: string, currency = 'DOP') {
      return (await q(f, `SELECT coalesce(sum(l.debit-l.credit),0)::numeric(18,2)::text AS n
        FROM accounting_journal_lines l JOIN accounting_journal_entries j ON j.id=l.entry_id AND j.tenant_id=l.tenant_id
        JOIN accounting_chart_of_accounts a ON a.id=l.account_id AND a.tenant_id=l.tenant_id
        WHERE l.tenant_id=$1 AND a.code=$2 AND j.currency=$3 AND j.entry_kind='POSTING'`,
      [f.tenantId, code, currency])).rows[0].n as string;
    }
    async function reconcile(f: CashFixture) {
      const anomalies = (await q(f, `SELECT
        (SELECT count(*) FROM payments p WHERE p.tenant_id=$1 AND
          p.amount<>(SELECT coalesce(sum(a.principal_amount+a.interest_amount+a.charges_amount+a.late_fee_amount+a.other_amount),0)
            FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id))::int AS allocation_mismatch,
        (SELECT count(*) FROM payments p LEFT JOIN payment_receipts r ON r.tenant_id=p.tenant_id AND r.payment_id=p.id
          WHERE p.tenant_id=$1 AND (r.id IS NULL OR (r.snapshot->>'amount')::numeric<>p.amount))::int AS receipt_mismatch,
        (SELECT count(*) FROM accounting_journal_entries j WHERE j.tenant_id=$1 AND j.entry_kind='POSTING' AND
          (SELECT coalesce(sum(l.debit-l.credit),1) FROM accounting_journal_lines l WHERE l.tenant_id=j.tenant_id AND l.entry_id=j.id)<>0)::int AS unbalanced,
        (SELECT count(*) FROM (SELECT source_type,source_id,operation_type FROM accounting_events
          WHERE tenant_id=$1 AND reversal_of_event_id IS NULL GROUP BY 1,2,3 HAVING count(*)>1) d)::int AS duplicated_events,
        (SELECT count(*) FROM accounting_events e LEFT JOIN accounting_journal_entries j ON j.tenant_id=e.tenant_id AND j.id=e.journal_entry_id
          WHERE e.tenant_id=$1 AND e.status IN ('POSTED','REVERSED') AND (j.id IS NULL OR j.currency<>e.currency))::int AS missing_or_currency,
        (SELECT count(*) FROM payments p LEFT JOIN loans l ON l.tenant_id=p.tenant_id AND l.id=p.loan_id
          WHERE p.tenant_id=$1 AND (l.id IS NULL OR l.currency<>p.currency))::int AS loan_link`, [f.tenantId])).rows[0];
      assert.deepEqual(anomalies, { allocation_mismatch: 0, receipt_mismatch: 0, unbalanced: 0,
        duplicated_events: 0, missing_or_currency: 0, loan_link: 0 });
      // Reuse the production reconciliation, not just test SQL.
      const dashboard = await run(f, () => closing.runReconciliation(req(f)));
      const critical = ['PORTFOLIO', 'UNBALANCED', 'JOURNALS_WITHOUT_SOURCE', 'CLOSED_PERIOD_VIOLATIONS', 'CASH'];
      assert.deepEqual(dashboard.sections.filter(s => critical.includes(s.key) && s.status === 'ERROR'), []);
      return dashboard;
    }
    async function trace(f: CashFixture, id: string) {
      const fact = (await q(f, `SELECT p.id,p.amount::text,p.status,p.currency,p.loan_id,p.payment_type,
        p.receipt_number,p.cash_session_id,p.method,
        (SELECT sum(a.principal_amount+a.interest_amount+a.late_fee_amount+a.charges_amount+a.other_amount)::text
          FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id) AS allocated,
        (SELECT sum(a.principal_amount)::text FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id) AS principal,
        (SELECT sum(a.interest_amount)::text FROM payment_allocations a WHERE a.tenant_id=p.tenant_id AND a.payment_id=p.id) AS interest,
        r.id AS receipt_id,r.snapshot,e.id AS event_id,e.status AS event_status,e.journal_entry_id
        FROM payments p JOIN payment_receipts r ON r.tenant_id=p.tenant_id AND r.payment_id=p.id
        JOIN accounting_events e ON e.tenant_id=p.tenant_id AND e.source_type='payment' AND e.source_id=p.id
          AND e.reversal_of_event_id IS NULL WHERE p.tenant_id=$1 AND p.id=$2`, [f.tenantId, id])).rows[0];
      assert.ok(fact, 'Actual payment → persisted receipt → event → journal');
      assert.equal(moneyToMinor(fact.amount), moneyToMinor(fact.allocated ?? '0'), 'Pago cobrado debe conservar su reparto persistido');
      assert.equal(moneyToMinor(fact.amount), moneyToMinor(fact.snapshot.amount));
      assert.ok(['POSTED', 'REVERSED'].includes(fact.event_status));
      const posting = (await q(f, `SELECT
        (SELECT sum(amount)::text FROM accounting_event_components WHERE tenant_id=$1 AND event_id=$2) AS components,
        sum(debit)::text AS debit,sum(credit)::text AS credit FROM accounting_journal_lines
        WHERE tenant_id=$1 AND entry_id=$3`, [f.tenantId, fact.event_id, fact.journal_entry_id])).rows[0];
      assert.equal(moneyToMinor(posting.components), moneyToMinor(fact.amount));
      assert.equal(moneyToMinor(posting.debit), moneyToMinor(fact.amount));
      assert.equal(posting.debit, posting.credit);
      const audit = await run(f, () => closing.getEntryAudit(req(f, {}, { entryId: fact.journal_entry_id })));
      const receivedAction = fact.payment_type === 'PRINCIPAL' ? 'PRINCIPAL_PREPAYMENT' : 'PAYMENT_RECEIVED';
      assert.ok(audit.trail.some(row => row.action === receivedAction));
      assert.ok(audit.trail.some(row => row.action === 'ACCOUNTING_ENTRY_POSTED'));
      assert.equal((await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1
        AND entity_id=$2 AND action=$3`, [f.tenantId, id, receivedAction])).rows[0].n, 1);
      return fact;
    }
    async function reports(f: CashFixture, currency = 'DOP') {
      const date = await today(f); const query = { from: `${date.slice(0, 4)}-01-01`, to: date, currency, scale: 'CENTS' };
      const statement = (name: string) => run(f, () => reporting.getStatement(req(f, {}, { statement: name }, query)));
      const trial: any = await statement('TRIAL_BALANCE');
      const sheet: any = await statement('BALANCE_SHEET');
      const income: any = await statement('INCOME_STATEMENT');
      assert.equal(trial.totals.debits, trial.totals.credits);
      assert.equal(sheet.totals.current.difference, '0.00');
      assert.deepEqual([trial, sheet, income].flatMap(r => r.validations.filter((v: any) => v.severity === 'ERROR')), []);
      const legacy = await run(f, () => accounting.trialBalance(req(f, {}, {}, { from: query.from, to: date, currency })));
      assert.ok(legacy.totals.every(row => row.balanced));
      const gl = await run(f, async () => accounting.generalLedger(req(f, {}, {},
        { accountId: await account(f, '1200'), from: query.from, to: date, currency })));
      assert.equal(gl.currency, currency);
      return { trial, sheet, income, gl };
    }

    await t.test('A/B/C/D/H/I/K/U: desembolso bancario → efectivo parcial/multicuota → cierre → reverso → informes', async () => {
      const f = await fixture('Ciclo'); const s = await open(f); const l = await loan(f, 24);
      assert.equal(await ledgerBalance(f, '1200'), '200.00');
      assert.equal(await ledgerBalance(f, '1120'), '-200.00');
      const first = await pay(f, body(l.id, 50, s.id)); assert.equal(first.status, 201);
      const a = await trace(f, first.body.id);
      assert.equal(await expected(f, s.id), 5000n);
      const schedule = (await q(f, `SELECT sum(total_amount-paid_amount)::text AS remaining
        FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active`, [f.tenantId, l.id])).rows[0];
      const final = await pay(f, body(l.id, Number(schedule.remaining), s.id, { method: 'TRANSFER', reference: 'P04-FINAL-BANK' })); assert.equal(final.status, 201, JSON.stringify(final.body));
      const b = await trace(f, final.body.id);
      assert.equal((await q(f, 'SELECT status FROM loans WHERE id=$1', [l.id])).rows[0].status, 'PAID');
      assert.equal(await ledgerBalance(f, '1200'), '0.00');
      const before = await reports(f);
      assert.equal(moneyToMinor(before.income.totals.current.income), moneyToMinor(a.interest) + moneyToMinor(b.interest));
      assert.equal(before.income.totals.current.expense, '0.00', 'Disbursement principal is not expense');
      const reversed = await voidPay(f, final.body.id); assert.equal(reversed.status, 200);
      const original = await trace(f, final.body.id); assert.equal(original.status, 'VOIDED');
      assert.equal(original.snapshot.status, 'VOIDED');
      assert.equal(await expected(f, s.id), 5000n);
      const net = (await q(f, `SELECT l.account_id,sum(l.debit-l.credit)::text AS n
        FROM accounting_journal_lines l JOIN accounting_journal_entries j ON j.tenant_id=l.tenant_id AND j.id=l.entry_id
        WHERE j.tenant_id=$1 AND j.source_type='payment' AND j.source_id=$2 GROUP BY l.account_id`, [f.tenantId, final.body.id])).rows;
      assert.ok(net.length > 0); assert.ok(net.every(row => row.n === '0.00'));
      const after = await reports(f);
      assert.equal(moneyToMinor(after.income.totals.current.income), moneyToMinor(a.interest));
      await reconcile(f);
      t.diagnostic(JSON.stringify({ scenario: 'Ciclo', principal: '200.00', partial: a.amount, partialCapital: a.principal,
        partialInterest: a.interest, finalPayment: b.amount, finalCapital: b.principal, finalInterest: b.interest,
        afterVoidIncome: after.income.totals.current.income, trialBalanced: true, balanceSheetDifference: '0.00' }));
    });

    await t.test('precisión: 0.01, 0.10, 0.99 llegan exactamente al banco, recibo, allocations y mayor', async () => {
      const f = await fixture('Centavos'); const s = await open(f); const l = await loan(f);
      for (const amount of [0.01, 0.10, 0.99]) {
        const p = await pay(f, body(l.id, amount, s.id, { method: 'TRANSFER', reference: 'P04-CENTS' })); assert.equal(p.status, 201); await trace(f, p.body.id);
      }
      assert.equal(await expected(f, s.id), 0n); assert.equal(await ledgerBalance(f, '1120'), '-198.90');
      assert.equal(await ledgerBalance(f, '1200'), '198.90');
      const r = await reports(f); assert.equal(r.income.totals.current.income, '0.00');
      await reconcile(f);
    });

    await t.test('E: abono anticipado usa motor vigente, reduce cartera y no transforma capital en ingreso', async () => {
      const f = await fixture('Anticipado'); const s = await open(f); const l = await loan(f);
      const p = await pay(f, body(l.id, 50, s.id, { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_PAYMENT' }));
      assert.equal(p.status, 201, JSON.stringify(p.body));
      const fact = await trace(f, p.body.id); assert.equal(fact.principal, '50.00');
      const execution = await run(f, () => readLoanAmortization(
        { tenantId: f.tenantId, userId: f.ownerId }, l.id, false, amortizationQuerySchema.parse({ view: 'EXECUTION' })));
      assert.ok(execution);
      assert.equal(execution.loanMovements.filter(movement => movement.paymentId === p.body.id).length, 1,
        'El reparto a nivel préstamo debe conservar el abono visible en amortización sin duplicarlo');
      assert.equal(execution.loanMovements.find(movement => movement.paymentId === p.body.id)?.amount, 50);
      assert.equal(await ledgerBalance(f, '1200'), '150.00'); assert.equal(await expected(f, s.id), 5000n);
      assert.equal((await reports(f)).income.totals.current.income, '0.00'); await reconcile(f);
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      assert.equal(await ledgerBalance(f, '1200'), '200.00'); assert.equal(await expected(f, s.id), 0n);
      const reversedExecution = await run(f, () => readLoanAmortization(
        { tenantId: f.tenantId, userId: f.ownerId }, l.id, false, amortizationQuerySchema.parse({ view: 'EXECUTION' })));
      assert.ok(reversedExecution);
      assert.equal(reversedExecution.loanMovements.filter(movement => movement.paymentId === p.body.id).length, 1);
      assert.equal(reversedExecution.loanMovements.find(movement => movement.paymentId === p.body.id)?.status, 'VOIDED');
      await trace(f, p.body.id); await reconcile(f);
    });

    await t.test('F/G: cuota vencida en DEFAULTED paga mora e interés antes de capital y llega a resultados', async () => {
      const f = await fixture('Mora DEFAULTED'); const s = await open(f); const l = await loan(f, 24);
      // Model elapsed time / delinquent state as a precondition, not a new fee rule.
      await q(f, `UPDATE loans SET status='DEFAULTED',product_snapshot=
        '{"lateFeeMode":"FLAT","lateFeePercent":0,"fixedPenalty":2,"gracePeriodDays":0}' WHERE id=$1`, [l.id]);
      await q(f, `UPDATE installments SET due_date=(now() AT TIME ZONE 'America/Santo_Domingo')::date-1
        WHERE loan_id=$1 AND installment_number=1 AND is_active`, [l.id]);
      const p = await pay(f, body(l.id, 10, s.id)); assert.equal(p.status, 201, JSON.stringify(p.body));
      const fact = await trace(f, p.body.id); assert.equal(fact.interest, '4.00'); assert.equal(fact.principal, '4.00');
      const fees = (await q(f, 'SELECT sum(late_fee_amount)::text AS n FROM payment_allocations WHERE payment_id=$1', [p.body.id])).rows[0].n;
      assert.equal(fees, '2.00'); assert.equal(await ledgerBalance(f, '1200'), '196.00');
      assert.equal(await expected(f, s.id), 1000n);
      assert.equal((await reports(f)).income.totals.current.income, '6.00');
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      assert.equal(await ledgerBalance(f, '1200'), '200.00'); assert.equal(await expected(f, s.id), 0n);
      assert.equal((await reports(f)).income.totals.current.income, '0.00'); await reconcile(f);
    });

    await t.test('libro físico: compensación monetaria exacta sin excepción nominal', async () => {
      const f = await fixture('Libro mixto'); const s = await open(f);
      const movement = (amount: number, extra: Record<string, unknown> = {}) => run(f, () => cash.addMovement(req(f,
        { movementType: 'OTHER', direction: 'INFLOW', category: 'Ingreso fixture', amount,
          reason: 'Ingreso aislado P0-4', idempotencyKey: randomUUID(), denominationLines: physicalCashLines(f, amount), ...extra }, { sessionId: s.id })));
      const physical = await movement(100, { denominationLines: [note(f, '100.00', 1)] });
      const nominal = await movement(10);
      assert.equal(await expected(f, s.id), 11000n);
      assert.notEqual((await reconcile(f)).sections.find(row => row.key === 'CASH')?.status, 'ERROR');
      await run(f, () => cash.reverseMovement(req(f, { reason: 'Compensar hecho nominal' }, { movementId: nominal.id })));
      assert.equal(await expected(f, s.id), 10000n); await reconcile(f);
      await run(f, () => cash.reverseMovement(req(f, { reason: 'Compensar hecho con billetes' }, { movementId: physical.id })));
      assert.equal(await expected(f, s.id), 0n); await reconcile(f);
      assert.equal((await reports(f)).income.totals.current.income, '0.00');
    });

    await t.test('desembolso: excepción de posting revierte préstamo, calendario y salida; retry deja un origen', async () => {
      const f = await fixture('Fallo desembolso'); const id = await readyLoan(f); const key = randomUUID();
      const name = `p04_disbursement_${randomUUID().replaceAll('-', '')}`;
      await q(f, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid THEN RAISE EXCEPTION 'P04_DISBURSEMENT_FAILURE'; END IF; RETURN NEW; END $$`);
      try {
        await q(f, `CREATE TRIGGER ${name} BEFORE INSERT ON accounting_journal_lines FOR EACH ROW EXECUTE FUNCTION ${name}()`);
        await assert.rejects(disburse(f, id, key), (e: Error) => e.message.includes('P04_DISBURSEMENT_FAILURE'));
        const state = (await q(f, `SELECT status,(SELECT count(*)::int FROM installments WHERE loan_id=$1) AS installments,
          (SELECT count(*)::int FROM loan_disbursements WHERE loan_id=$1) AS disbursements FROM loans WHERE id=$1`, [id])).rows[0];
        assert.deepEqual(state, { status: 'READY_FOR_DISBURSEMENT', installments: 0, disbursements: 0 });
        assert.equal(await ledgerBalance(f, '1200'), '0.00');
      } finally {
        await q(f, `DROP TRIGGER IF EXISTS ${name} ON accounting_journal_lines`); await q(f, `DROP FUNCTION ${name}()`);
      }
      const original = await disburse(f, id, key); assert.equal(await disburse(f, id, key), original);
      assert.equal(await ledgerBalance(f, '1200'), '200.00'); assert.equal(await ledgerBalance(f, '1120'), '-200.00');
      await reports(f); await reconcile(f);
    });

    await t.test('A/K/P: banco → gaveta con billetes → desembolso CASH → cobro → depósito → informes', async () => {
      const f = await fixture('Billetes'); const date = await today(f);
      const asOfficer = (value: unknown) => fakeRequest(f, f.officerId,
        { permissions: ['cash.view', 'cash.vault.manage', 'cash.custody.open', 'cash.sessions.fund'], body: value });
      await run(f, () => vaultDay.openVaultDay(req(f, { branchId: f.branchId, currency: 'DOP', lines: [],
        notes: 'Apertura P0-4', idempotencyKey: randomUUID() })));
      await run(f, () => vaultService.fundVault(req(f, { branchId: f.branchId, currency: 'DOP', amount: 1000,
        lines: [note(f, '200.00', 5)], reason: 'Fondo de fixture P0-4', idempotencyKey: randomUUID() })));
      await withTenant(f.tenantId, async client => {
        const vault = await vaults.ensureVault(client, { tenantId: f.tenantId, branchId: f.branchId, currency: 'DOP', actorId: f.ownerId });
        await officers.createAssignment(client, { tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id,
          officerUserId: f.officerId, actorId: f.ownerId, reason: 'Oficial de prueba', effectiveFrom: date, effectiveUntil: null });
        await cashiers.createAssignment(client, { tenantId: f.tenantId, branchId: f.branchId, vaultId: vault.id,
          cashRegisterId: f.registerId, currency: 'DOP', cashierUserId: f.ownerId, actorId: f.ownerId,
          reason: 'Cajero habilitado de prueba', effectiveFrom: date, effectiveUntil: null });
        const { assign } = await import('../src/modules/users/operational-functions.repository.js');
        await assign(client, { tenantId: f.tenantId, userId: f.ownerId, functionCode: 'CASHIER',
          branchId: f.branchId, effectiveFrom: date, reason: 'Nombramiento de prueba P0-4', actorId: f.ownerId });
      });
      await run(f, () => vaultService.openCustody(asOfficer({ branchId: f.branchId, currency: 'DOP',
        lines: [note(f, '200.00', 1)], idempotencyKey: randomUUID() })));
      const delivery = await run(f, () => deliveries.registerDelivery(asOfficer({ cashierUserId: f.ownerId,
        cashRegisterId: f.registerId, deliveryType: 'OPENING', amount: 200, lines: [note(f, '200.00', 1)],
        reason: 'Fondo inicial de prueba', idempotencyKey: randomUUID() })));
      await run(f, () => deliveries.confirmDelivery(req(f, { confirmedAmount: 200, lines: [note(f, '200.00', 1)] }, { deliveryId: delivery.id })));
      const s = (await q(f, 'SELECT id FROM cash_sessions WHERE tenant_id=$1 AND cash_register_id=$2', [f.tenantId, f.registerId])).rows[0];
      const bank = await run(f, async () => operations.createBankAccount(req(f,
        { branchId: f.branchId, currency: 'DOP', name: 'Banco con gaveta', glAccountId: await account(f, '1120') })));
      const id = await readyLoan(f); const key = randomUUID();
      const value = { expectedLoanId: id, method: 'CASH', cashSessionId: s.id,
        denominationLines: [note(f, '200.00', 1)], reason: 'Desembolso con billetes P0-4' };
      const first = await run(f, () => invoke(postLoanDisbursement, req(f, value, { id }, {}, key)));
      const replay = await run(f, () => invoke(postLoanDisbursement, req(f, value, { id }, {}, key)));
      assert.equal(first.status, 201, JSON.stringify(first.body)); assert.equal(replay.body.id, first.body.id);
      assert.equal(await expected(f, s.id), 0n); await reconcile(f);
      const p = await pay(f, body(id, 100, s.id, { receivedDenominationLines: [note(f, '100.00', 1)] }));
      assert.equal(p.status, 201, JSON.stringify(p.body)); await trace(f, p.body.id);
      assert.equal(await expected(f, s.id), 10000n); await reconcile(f);
      await assert.rejects(run(f, () => cash.submit(req(f, { declarations: [{ method: 'CASH', declaredAmount: 100 }], idempotencyKey: randomUUID() }, { sessionId: s.id }))), (e: { code: string }) => e.code === 'CASH_DENOMINATION_REQUIRED');
      assert.equal((await q(f, 'SELECT status FROM cash_sessions WHERE id=$1', [s.id])).rows[0].status, 'OPEN');
      await run(f, () => cash.addMovement(req(f, { movementType: 'DEPOSIT', direction: 'OUTFLOW', category: 'Depósito banco',
        amount: 100, reason: 'Depósito real de fixture', bankAccountId: bank.id, denominationLines: [note(f, '100.00', 1)],
        idempotencyKey: randomUUID() }, { sessionId: s.id })));
      assert.equal(await expected(f, s.id), 0n); assert.equal(await ledgerBalance(f, '1105'), '0.00');
      assert.equal(await ledgerBalance(f, '1200'), '100.00'); assert.equal(await ledgerBalance(f, '1120'), '-900.00');
      await close(f, s.id, 0); await reconcile(f); assert.equal((await reports(f)).income.totals.current.income, '0.00');
      t.diagnostic('Billetes E2E: bóveda1000 → entrega200 → desembolso200 → cobro100 → depósito100; gaveta0, bóveda800, cartera100, banco-900; ingresos0');
    });

    await t.test('W/X: seis retries concurrentes producen un solo hecho; contenido distinto no cambia ningún saldo', async () => {
      const f = await fixture('Replay'); const s = await open(f); const l = await loan(f); const value = body(l.id, 100, s.id);
      const results = await Promise.all(Array.from({ length: 6 }, () => pay(f, value)));
      assert.equal(new Set(results.map(r => r.body.id)).size, 1);
      assert.equal(results.filter(r => r.status === 201).length, 1);
      const conflict = await pay(f, { ...value, amount: 99 }); assert.equal(conflict.status, 409);
      assert.equal((await q(f, 'SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 1);
      await trace(f, results[0].body.id);
      assert.equal(await expected(f, s.id), 10000n); assert.equal(await ledgerBalance(f, '1200'), '100.00');
      await reconcile(f);
    });

    // Real PostgreSQL exceptions at four persistence boundaries. Test-only
    // triggers are tenant-specific, never applied as migrations, and removed
    // in finally before a real retry with the original request/key.
    for (const [label, table, timing, predicate] of [
      ['cash after payment insert', 'cash_sessions', 'UPDATE', 'NEW.tenant_id'],
      ['journal after cash link/allocation', 'accounting_journal_lines', 'INSERT', 'NEW.tenant_id'],
      ['receipt after posting', 'payment_receipts', 'INSERT', 'NEW.tenant_id'],
      ['audit after receipt', 'audit_logs', 'INSERT', 'NEW.tenant_id']
    ] as const) {
      await t.test(`failure boundary ${label}: complete rollback and retry`, async () => {
        const f = await fixture(label); const s = await open(f); const l = await loan(f); const value = body(l.id, 100, s.id);
        const name = `p04_fault_${randomUUID().replaceAll('-', '')}`;
        const counts = async () => (await q(f, `SELECT
          (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
          (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) AS allocations,
          (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) AS receipts,
          (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1) AS events,
          (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1) AS journals,
          (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits,
          (SELECT sum(paid_amount)::text FROM installments WHERE tenant_id=$1) AS paid`, [f.tenantId])).rows[0];
        const before = await counts();
        await q(f, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF ${predicate}='${f.tenantId}'::uuid ${table === 'audit_logs' ? "AND NEW.action='PAYMENT_RECEIVED'" : ''}
          THEN RAISE EXCEPTION 'P04_INJECTED_DB_FAILURE'; END IF; RETURN NEW; END $$`);
        try {
          await q(f, `CREATE TRIGGER ${name} BEFORE ${timing} ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`);
          await assert.rejects(pay(f, value), (error: Error) => error.message.includes('P04_INJECTED_DB_FAILURE'));
          assert.deepEqual(await counts(), before);
          assert.equal(await expected(f, s.id), 0n); assert.equal(await ledgerBalance(f, '1200'), '200.00');
        } finally {
          await q(f, `DROP TRIGGER IF EXISTS ${name} ON ${table}`);
          await q(f, `DROP FUNCTION ${name}()`);
        }
        const retry = await pay(f, value); assert.equal(retry.status, 201);
        await trace(f, retry.body.id); assert.equal(await expected(f, s.id), 10000n); await reconcile(f);
      });
    }

    await t.test('el control de allocations persistidas rechaza pérdida silenciosa y revierte todos los efectos', async () => {
      const f = await fixture('Guarda reparto'); const s = await open(f); const l = await loan(f);
      const value = body(l.id, 50, s.id, { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_PAYMENT' });
      const name = `p04_skip_allocation_${randomUUID().replaceAll('-', '')}`;
      await q(f, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid THEN RETURN NULL; END IF; RETURN NEW; END $$`);
      try {
        await q(f, `CREATE TRIGGER ${name} BEFORE INSERT ON payment_allocations FOR EACH ROW EXECUTE FUNCTION ${name}()`);
        await assert.rejects(pay(f, value), (e: { code: string }) => e.code === 'PAYMENT_ALLOCATION_MISMATCH');
        assert.equal((await q(f, 'SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
        assert.equal(await ledgerBalance(f, '1200'), '200.00'); assert.equal(await expected(f, s.id), 0n);
      } finally {
        await q(f, `DROP TRIGGER IF EXISTS ${name} ON payment_allocations`); await q(f, `DROP FUNCTION ${name}()`);
      }
      const retry = await pay(f, value); assert.equal(retry.status, 201); await trace(f, retry.body.id); await reconcile(f);
    });

    await t.test('mapeo ausente: UNMAPPED durable y visible → resolver → POSTED una vez, sin volver a cobrar', async () => {
      const f = await fixture('Cola'); const s = await open(f); const l = await loan(f, 24);
      const role = (await q(f, `UPDATE accounting_account_roles SET status='INACTIVE',disabled_by=$2,disabled_at=now()
        WHERE tenant_id=$1 AND role_code='INTEREST_INCOME' AND status='ACTIVE' RETURNING account_id`, [f.tenantId, f.ownerId])).rows[0];
      assert.ok(role);
      const p = await pay(f, body(l.id, 100, s.id)); assert.equal(p.status, 201);
      const e = (await q(f, `SELECT status,journal_entry_id,unmapped_operation_id FROM accounting_events
        WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2 AND reversal_of_event_id IS NULL`, [f.tenantId, p.body.id])).rows[0];
      assert.equal(e.status, 'UNMAPPED'); assert.equal(e.journal_entry_id, null); assert.ok(e.unmapped_operation_id);
      const pending = await run(f, () => closing.runReconciliation(req(f)));
      assert.equal(pending.sections.find(s => s.key === 'EVENTS_WITHOUT_JOURNAL')?.status, 'WARNING');
      await run(f, () => accounting.saveAccountRole(req(f, { roleCode: 'INTEREST_INCOME', currency: 'DOP',
        accountId: role.account_id, changeReason: 'Restituir configuración de fixture P0-4' })));
      await run(f, () => accounting.resolveUnmapped(req(f, {}, { unmappedId: e.unmapped_operation_id })));
      await trace(f, p.body.id); assert.equal(await expected(f, s.id), 10000n); await reports(f); await reconcile(f);
    });

    await t.test('L: transferencia cobrada aumenta banco/control, no efectivo, y su reverso deja neto cero', async () => {
      const f = await fixture('Banco'); const s = await open(f); const l = await loan(f);
      const p = await pay(f, body(l.id, 100, s.id, { method: 'TRANSFER', reference: 'P04-TRANSFER' }));
      assert.equal(p.status, 201); await trace(f, p.body.id);
      assert.equal(await expected(f, s.id), 0n); assert.equal(await ledgerBalance(f, '1120'), '-100.00');
      assert.equal((await q(f, 'SELECT count(*)::int AS n FROM cash_denomination_movements WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      assert.equal(await ledgerBalance(f, '1120'), '-200.00'); await reports(f); await reconcile(f);
    });

    await t.test('J: void A con pago B posterior rechaza sin cambiar Caja, recibos, cartera ni diario', async () => {
      const f = await fixture('Orden'); const s = await open(f); const l = await loan(f);
      const a = await pay(f, body(l.id, 50, s.id)); const b = await pay(f, body(l.id, 50, s.id));
      const rejected = await voidPay(f, a.body.id); assert.equal(rejected.status, 409);
      assert.equal(await expected(f, s.id), 10000n); assert.equal(await ledgerBalance(f, '1200'), '100.00');
      await trace(f, a.body.id); await trace(f, b.body.id); await reconcile(f);
    });

    await t.test('O/I: void después de cierre conserva contado histórico y genera compensación única', async () => {
      const f = await fixture('Cierre'); const s = await open(f); const l = await loan(f);
      const p = await pay(f, body(l.id, 100, s.id)); const closed = await close(f, s.id, 100);
      const snapshot = (await q(f, 'SELECT to_jsonb(c) AS value FROM cash_session_closures c WHERE id=$1', [closed.id])).rows[0].value;
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      assert.equal((await voidPay(f, p.body.id)).status, 409);
      assert.deepEqual((await q(f, 'SELECT to_jsonb(c) AS value FROM cash_session_closures c WHERE id=$1', [closed.id])).rows[0].value, snapshot);
      assert.equal((await q(f, 'SELECT count(*)::int AS n FROM cash_post_closure_adjustments WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 1);
      await trace(f, p.body.id); await reports(f); await reconcile(f);
    });

    await t.test('void: fallo de auditoría revierte compensador, snapshot y recibo juntos; retry preserva historia', async () => {
      const f = await fixture('Fallo reverso'); const s = await open(f); const l = await loan(f);
      const p = await pay(f, body(l.id, 100, s.id)); const name = `p04_void_${randomUUID().replaceAll('-', '')}`;
      await q(f, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${f.tenantId}'::uuid AND NEW.action='PAYMENT_VOIDED'
        THEN RAISE EXCEPTION 'P04_VOID_FAILURE'; END IF; RETURN NEW; END $$`);
      try {
        await q(f, `CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
        await assert.rejects(voidPay(f, p.body.id), (e: Error) => e.message.includes('P04_VOID_FAILURE'));
        const fact = await trace(f, p.body.id); assert.equal(fact.status, 'CONFIRMED'); assert.equal(fact.event_status, 'POSTED');
        assert.equal((await q(f, 'SELECT count(*)::int AS n FROM accounting_journal_entries WHERE tenant_id=$1 AND reversal_of_entry_id IS NOT NULL', [f.tenantId])).rows[0].n, 0);
        assert.equal(await expected(f, s.id), 10000n); assert.equal(await ledgerBalance(f, '1200'), '100.00');
      } finally {
        await q(f, `DROP TRIGGER IF EXISTS ${name} ON audit_logs`); await q(f, `DROP FUNCTION ${name}()`);
      }
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      await trace(f, p.body.id); assert.equal(await expected(f, s.id), 0n);
      assert.equal(await ledgerBalance(f, '1200'), '200.00'); await reports(f); await reconcile(f);
    });

    await t.test('período contable cerrado rechaza void retroactivo, sin modificar origen, recibo, Caja ni mayor', async () => {
      const f = await fixture('Periodo cerrado'); const l = await loan(f);
      const p = await pay(f, body(l.id, 100)); await trace(f, p.body.id);
      // The period is owned by the journal; no direct UPDATE to simulate closure.
      const entry = (await q(f, `SELECT j.period_id FROM accounting_journal_entries j JOIN accounting_events e
        ON e.tenant_id=j.tenant_id AND e.journal_entry_id=j.id WHERE e.tenant_id=$1 AND e.source_type='payment' AND e.source_id=$2`, [f.tenantId, p.body.id])).rows[0];
      assert.ok(entry.period_id);
      await run(f, () => accounting.closePeriod(req(f, { reason: 'Cierre formal aislado P0-4' }, { periodId: entry.period_id })));
      await assert.rejects(voidPay(f, p.body.id), (e: Error) => e.message.includes('ACCOUNTING_PERIOD_CLOSED'));
      const fact = await trace(f, p.body.id); assert.equal(fact.status, 'CONFIRMED'); assert.equal(fact.event_status, 'POSTED');
      assert.equal(await ledgerBalance(f, '1200'), '100.00'); assert.equal(await ledgerBalance(f, '1120'), '-100.00');
      await reports(f); await reconcile(f);
    });

    await t.test('F04-03: CASH nominal se rechaza sin efectos; owner custodia billetes reales y cierra contabilidad', async () => {
      const f = await fixture('Owner físico'); const s = await open(f); const l = await loan(f);
      const value = body(l.id, 100, s.id); value.receivedDenominationLines = [];
      const counts = async () => (await q(f, `SELECT
        (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
        (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) AS allocations,
        (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) AS receipts,
        (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1) AS events,
        (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1) AS journals,
        (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) AS audits`, [f.tenantId])).rows[0];
      const before = await counts();
      for (let retry = 0; retry < 2; retry++) {
        await assert.rejects(pay(f, value), (e: { code: string }) => e.code === 'CASH_DENOMINATION_REQUIRED');
        assert.deepEqual(await counts(), before); assert.equal(await expected(f, s.id), 0n);
        assert.equal(await ledgerBalance(f, '1105'), '0.00'); assert.equal(await ledgerBalance(f, '1200'), '200.00');
      }
      value.receivedDenominationLines = [{ denominationId: randomUUID(), quantity: 1 }];
      await assert.rejects(pay(f, value), (e: { code: string }) => e.code === 'CASH_DENOMINATION_INVALID');
      assert.deepEqual(await counts(), before); assert.equal(await expected(f, s.id), 0n);
      value.receivedDenominationLines = [note(f, '100.00', 1)];
      const p = await pay(f, value); assert.equal(p.status, 201); await trace(f, p.body.id);
      assert.equal(await expected(f, s.id), 10000n); assert.equal(await ledgerBalance(f, '1105'), '100.00');
      const physical = (await q(f, `SELECT sum((CASE WHEN m.direction='IN' THEN m.quantity ELSE -m.quantity END)*d.face_value)::text AS amount
        FROM cash_denomination_movements m JOIN currency_denominations d ON d.id=m.denomination_id
        WHERE m.tenant_id=$1 AND m.cash_session_id=$2`, [f.tenantId,s.id])).rows[0].amount;
      assert.equal(moneyToMinor(physical), 10000n);
      await assert.rejects(run(f, () => cash.submit(req(f, {
        declarations: [{ method: 'CASH', declaredAmount: 100 }], idempotencyKey: randomUUID()
      }, { sessionId: s.id }))), (e: { code: string }) => e.code === 'CASH_DENOMINATION_REQUIRED');
      assert.equal((await q(f, 'SELECT status FROM cash_sessions WHERE id=$1', [s.id])).rows[0].status, 'OPEN');
      await close(f, s.id, 100); await reconcile(f);
      const counted = (await q(f, 'SELECT expected_total::text,declared_total::text FROM cash_session_closures WHERE cash_session_id=$1', [s.id])).rows[0];
      assert.deepEqual(counted, { expected_total: '100.00', declared_total: '100.00' });
      const entry = (await q(f, `SELECT j.period_id FROM accounting_journal_entries j JOIN accounting_events e
        ON e.tenant_id=j.tenant_id AND e.journal_entry_id=j.id WHERE e.tenant_id=$1 AND e.source_type='payment' AND e.source_id=$2`,
        [f.tenantId, p.body.id])).rows[0];
      await run(f, () => accounting.closePeriod(req(f, { reason: 'Cierre de jornada físicamente acreditada' }, { periodId: entry.period_id })));
      assert.equal((await q(f, 'SELECT status FROM accounting_periods WHERE id=$1', [entry.period_id])).rows[0].status, 'CLOSED');
    });

    await t.test('F04-03: recibido menos cambio conserva físico; desglose incorrecto no deja hechos', async () => {
      const f = await fixture('Cambio owner'); const s = await open(f); const l = await loan(f);
      await run(f, () => cash.addMovement(req(f, { movementType: 'OTHER', direction: 'INFLOW', category: 'Fondo físico',
        amount: 100, reason: 'Fondo contado de prueba', idempotencyKey: randomUUID(),
        denominationLines: [note(f, '100.00', 1)] }, { sessionId: s.id })));
      const incorrect = body(l.id, 100, s.id, { receivedDenominationLines: [note(f, '200.00', 1)] });
      await assert.rejects(pay(f, incorrect), (e: { code: string }) => e.code === 'CASH_DENOMINATION_SUM_MISMATCH');
      assert.equal((await q(f, 'SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
      assert.equal(await expected(f, s.id), 10000n); assert.equal(await ledgerBalance(f, '1200'), '200.00');
      const p = await pay(f, { ...incorrect, changeDenominationLines: [note(f, '100.00', 1)] });
      assert.equal(p.status, 201); await trace(f, p.body.id);
      assert.equal(await expected(f, s.id), 20000n); await reconcile(f);
      const replay = await pay(f, { ...incorrect, changeDenominationLines: [note(f, '100.00', 1)] });
      assert.equal(replay.body.id, p.body.id); assert.equal(await expected(f, s.id), 20000n);
      assert.equal((await voidPay(f, p.body.id)).status, 200);
      assert.equal(await expected(f, s.id), 10000n); await reconcile(f);
    });

    await t.test('F04-03: asignar y retirar cajero concurrentemente no cambia al custodio de la sesión', async () => {
      const f = await fixture('Asignación concurrente'); const s = await open(f); const l = await loan(f);
      await q(f, `INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by)
        VALUES ($1,$2,$3,true,$4) ON CONFLICT DO NOTHING`, [f.tenantId, f.cashierId, f.branchId, f.ownerId]);
      const [assignment, p] = await Promise.all([
        run(f, async () => cashierService.assignCashier(req(f, { branchId: f.branchId, cashRegisterId: f.registerId,
          cashierUserId: f.cashierId, effectiveFrom: await today(f), reason: 'Asignación válida concurrente' }))),
        pay(f, body(l.id, 50, s.id))
      ]);
      assert.equal(p.status, 201);
      const [withdrawal, second] = await Promise.allSettled([
        run(f, () => cashierService.changeAssignmentStatus(req(f, { action: 'DISABLE', reason: 'Retirada concurrente' }, { assignmentId: assignment.id }))),
        pay(f, body(l.id, 50, s.id))
      ]);
      assert.equal(withdrawal.status, 'rejected');
      if (withdrawal.status === 'rejected') assert.equal(withdrawal.reason.code, 'CASH_CASHIER_ASSIGNMENT_HAS_ACTIVE_SESSION');
      assert.equal(second.status, 'fulfilled');
      assert.equal((await q(f, 'SELECT responsible_user_id FROM cash_sessions WHERE id=$1', [s.id])).rows[0].responsible_user_id, f.ownerId);
      const custodians = (await q(f, `SELECT DISTINCT cashier_user_id FROM cash_denomination_movements
        WHERE tenant_id=$1 AND cash_session_id=$2`, [f.tenantId, s.id])).rows.map(row => row.cashier_user_id);
      assert.deepEqual(custodians, [f.ownerId]); assert.equal(await expected(f, s.id), 10000n); await reconcile(f);
    });

    await t.test('F04-03: cobro y depósito físicos simultáneos serializan; sin billetes no hay reverso', async () => {
      const f = await fixture('Movimiento concurrente'); const s = await open(f); const l = await loan(f);
      const bank = await run(f, async () => operations.createBankAccount(req(f,
        { branchId: f.branchId, currency: 'DOP', name: 'Banco prueba', glAccountId: await account(f, '1120') })));
      await run(f, () => cash.addMovement(req(f, { movementType: 'OTHER', direction: 'INFLOW', category: 'Fondo físico',
        amount: 100, reason: 'Fondo contado de prueba', idempotencyKey: randomUUID(), denominationLines: [note(f, '100.00', 1)] }, { sessionId: s.id })));
      const deposit = () => run(f, () => cash.addMovement(req(f, { movementType: 'DEPOSIT', direction: 'OUTFLOW', category: 'Depósito banco',
        amount: 100, reason: 'Depósito contado', bankAccountId: bank.id, idempotencyKey: randomUUID(),
        denominationLines: [note(f, '100.00', 1)] }, { sessionId: s.id })));
      const [p] = await Promise.all([pay(f, body(l.id, 100, s.id)), deposit()]);
      assert.equal(p.status, 201); assert.equal(await expected(f, s.id), 10000n); await trace(f, p.body.id); await reconcile(f);
      await deposit(); assert.equal(await expected(f, s.id), 0n); await close(f, s.id, 0); await reconcile(f);
      const closuresBefore = (await q(f, 'SELECT to_jsonb(c) AS v FROM cash_session_closures c WHERE cash_session_id=$1', [s.id])).rows;
      await assert.rejects(voidPay(f, p.body.id), (e: { code: string }) => e.code === 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY');
      const original = await trace(f, p.body.id); assert.equal(original.status, 'CONFIRMED');
      assert.equal(await ledgerBalance(f, '1105'), '0.00'); assert.equal(await expected(f, s.id), 0n);
      assert.deepEqual((await q(f, 'SELECT to_jsonb(c) AS v FROM cash_session_closures c WHERE cash_session_id=$1', [s.id])).rows, closuresBefore);
      await reconcile(f);
    });

    await t.test('F04-03: historia nominal sembrada conserva discrepancia; no se auto-regulariza', async () => {
      const f = await fixture('Historia nominal'); const s = await open(f); const l = await loan(f);
      const id = randomUUID(); const date = await today(f);
      // Fixture histórico explícito del camino antiguo: no se invoca el nuevo
      // cobro para fabricar un PASS y no se modifica historia de ninguna instalación.
      await run(f, () => withTenant(f.tenantId, async client => {
        await client.query(`INSERT INTO payments (id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,
          method,payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,
          collection_branch_id,collection_branch_source,payment_channel,cash_link_status,synchronized_at,cash_session_id,cash_register_id)
          VALUES ($1,$2,$3,$4,'DOP',100,now(),'CASH','INSTALLMENT',$5,'CONFIRMED',$6,200,100,$5,$7,
            'LOAN_SERVICING_BRANCH','IN_PERSON','SESSION_LINKED',now(),$8,$9)`,
        [id, f.tenantId, l.id, `LEG-${id.slice(0,8)}`, f.ownerId, date, f.branchId, s.id, f.registerId]);
        await client.query(`INSERT INTO payment_allocations (tenant_id,payment_id,installment_number_snapshot,amount,
          principal_amount,interest_amount,late_fee_amount,charges_amount,other_amount)
          VALUES ($1,$2,1,100,100,0,0,0,0)`, [f.tenantId,id]);
        await client.query(`UPDATE installments SET paid_amount=100,status='PAID'
          WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`, [f.tenantId,l.id]);
        await recordAllocatedAccountingEvent(client, { tenantId: f.tenantId, operationType: 'LOAN_PAYMENT',
          controlRole: 'PAYMENT_CASH_CONTROL', sourceType: 'payment', sourceId: id, branchId: f.branchId, currency: 'DOP',
          amount: '100.00', operationalDate: date, description: 'Fixture de historia nominal', actorId: f.ownerId,
          components: [{ component: 'PRINCIPAL', amount: '100.00', loanId: l.id }] });
      }));
      assert.equal(await expected(f,s.id),10000n); assert.equal(await ledgerBalance(f,'1105'),'100.00');
      assert.equal((await q(f,'SELECT count(*)::int AS n FROM cash_denomination_movements WHERE tenant_id=$1',[f.tenantId])).rows[0].n,0);
      const check = await run(f, () => closing.runReconciliation(req(f)));
      assert.equal(check.sections.find(row => row.key==='CASH')!.status,'ERROR');
      const period = (await q(f, `SELECT j.period_id FROM accounting_journal_entries j JOIN accounting_events e
        ON e.tenant_id=j.tenant_id AND e.journal_entry_id=j.id WHERE e.tenant_id=$1 AND e.source_id=$2`, [f.tenantId,id])).rows[0];
      await assert.rejects(run(f, () => accounting.closePeriod(req(f,{reason:'Debe seguir bloqueado'}, {periodId:period.period_id}))),
        (e: { status?: number; details?: { preflight?: { blockers?: Array<{ code: string }> } } }) =>
          e.status === 409 && !!e.details?.preflight?.blockers?.some(b => b.code === 'CASH_RECONCILIATION_MISMATCH'));
      assert.equal((await q(f,'SELECT count(*)::int AS n FROM cash_denomination_movements WHERE tenant_id=$1',[f.tenantId])).rows[0].n,0);
    });

    await t.test('Y: dos cobros distintos concurrentes conservan todos los hechos y saldos', async () => {
      const f = await fixture('Dos cobros'); const s = await open(f); const l = await loan(f);
      const results = await Promise.all([50, 100].map(amount => pay(f, body(l.id, amount, s.id))));
      assert.ok(results.every(r => r.status === 201));
      for (const result of results) await trace(f, result.body.id);
      assert.equal(await expected(f, s.id), 15000n); assert.equal(await ledgerBalance(f, '1200'), '50.00');
      await reports(f); await reconcile(f);
    });
    await t.test('Y: cobro y reverso simultáneos serializan sin perder saldo ni historia', async () => {
      const f = await fixture('Cobro reverso'); const s = await open(f); const l = await loan(f);
      const a = await pay(f, body(l.id, 50, s.id));
      const [reversed, paid] = await Promise.all([voidPay(f, a.body.id), pay(f, body(l.id, 50, s.id))]);
      assert.equal(paid.status, 201); assert.ok([200, 409].includes(reversed.status));
      const total = reversed.status === 200 ? 5000n : 10000n;
      assert.equal(await expected(f, s.id), total);
      assert.equal(moneyToMinor(await ledgerBalance(f, '1200')), 20000n - total);
      await trace(f, a.body.id); await trace(f, paid.body.id); await reports(f); await reconcile(f);
      t.diagnostic(`Cobro/reverso real: void HTTP ${reversed.status}; cobro ${paid.status}; neto ${minorToMoneyText(total)}`);
    });
    await t.test('Y: cobro y cierre simultáneos conservan cierre y ajuste según orden real', async () => {
      const f = await fixture('Cobro cierre'); const s = await open(f); const l = await loan(f);
      const results = await Promise.allSettled([pay(f, body(l.id, 100, s.id)), close(f, s.id, 100)]);
      const payment = results[0]; const closure = results[1];
      assert.equal(closure.status, 'fulfilled', closure.status === 'rejected' ? JSON.stringify(closure.reason) : '');
      if (payment.status === 'rejected') {
        assert.equal(payment.reason.code, 'CASH_SESSION_CLOSED');
        assert.equal((await q(f, 'SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1', [f.tenantId])).rows[0].n, 0);
        assert.equal(await ledgerBalance(f, '1200'), '200.00');
        await reports(f); await reconcile(f);
        t.diagnostic('Cobro/cierre real: cierre primero; cobro rechazado CASH_SESSION_CLOSED, dinero sin cambios');
        return;
      }
      assert.equal(payment.value.status, 201); await trace(f, payment.value.body.id);
      const saved = (await q(f, `SELECT p.cash_link_status,c.expected_total::text,
        (SELECT count(*)::int FROM cash_post_closure_adjustments WHERE tenant_id=$1) AS adjustments
        FROM payments p JOIN cash_session_closures c ON c.tenant_id=p.tenant_id AND c.cash_session_id=p.cash_session_id
        WHERE p.tenant_id=$1 AND p.id=$2`, [f.tenantId, payment.value.body.id])).rows[0];
      assert.ok(saved.cash_link_status === 'SESSION_LINKED' && saved.expected_total === '100.00' && saved.adjustments === 0
        || saved.cash_link_status === 'LATE_ADJUSTMENT' && saved.expected_total === '0.00' && saved.adjustments === 1);
      await reports(f); await reconcile(f); t.diagnostic(JSON.stringify({ scenario: 'Cobro/cierre', ...saved }));
    });

    await t.test('Q/R/S/T: gasto/AP y nómina/devengo/pago atraviesan banco y resultados sin doble gasto', async () => {
      const f = await fixture('Tesorería'); const date = await today(f);
      const bank = await run(f, async () => operations.createBankAccount(req(f,
        { branchId: f.branchId, name: 'Banco aislado P0-4', currency: 'DOP', glAccountId: await account(f, '1120') })));
      const expense = await run(f, async () => operations.createExpense(req(f,
        { branchId: f.branchId, businessDate: date, currency: 'DOP', description: 'Factura aislada P0-4',
          expenseAccountId: await account(f, '5300'), payableAccountId: await account(f, '2100'),
          baseAmount: '100.00', idempotencyKey: randomUUID() })));
      const accrued = await reports(f); assert.equal(accrued.income.totals.current.expense, '100.00');
      const expenseKey = randomUUID();
      const payout = () => run(f, () => operations.payExpenseFromBank(req(f,
        { bankAccountId: bank.id, businessDate: date, idempotencyKey: expenseKey }, { expenseId: expense.id })));
      const paid = await payout(); const replay = await payout(); assert.equal(paid.id, replay.id);
      assert.equal((await reports(f)).income.totals.current.expense, '100.00');
      for (const [roleCode, code] of [['PAYROLL_EXPENSE', '5300'], ['PAYROLL_NET_PAYABLE', '2100']]) {
        await run(f, async () => accounting.saveAccountRole(req(f,
          { roleCode, currency: 'DOP', accountId: await account(f, code), changeReason: 'Configuración nómina aislada P0-4' })));
      }
      const employee = (await q(f, `INSERT INTO employees (tenant_id,employee_code,first_name,last_name,position,hired_on,base_salary,currency,created_by)
        VALUES ($1,'P04-EMP','Fixture','Nómina','Prueba',$2,50,'DOP',$3) RETURNING id`, [f.tenantId, date, f.ownerId])).rows[0].id;
      const period = (await q(f, `INSERT INTO payroll_periods (tenant_id,code,name,starts_on,ends_on,pay_date,pay_frequency,currency,
        status,branch_id,employee_count,total_gross,total_deductions,total_net,calculated_at,calculated_by,created_by)
        VALUES ($1,'P04-NOM','Nómina aislada',$2,$2,$2,'MONTHLY','DOP','CALCULATED',$3,1,50,0,50,now(),$4,$4) RETURNING id`,
      [f.tenantId, date, f.branchId, f.ownerId])).rows[0].id;
      await q(f, `INSERT INTO payroll_items (tenant_id,period_id,employee_id,employee_snapshot,base_salary_snapshot,currency,gross_amount,deductions_amount,net_amount)
        VALUES ($1,$2,$3,'{"fullName":"Fixture Nómina"}',50,'DOP',50,0,50)`, [f.tenantId, period, employee]);
      assert.equal((await run(f, () => invoke(payroll.postPayrollApproval, req(f, {}, { id: period })))).status, 200);
      assert.equal((await reports(f)).income.totals.current.expense, '150.00');
      assert.equal((await run(f, () => invoke(payroll.postPayrollClosure, req(f, {}, { id: period })))).status, 200);
      assert.equal(await ledgerBalance(f, '2100'), '-50.00');
      const key = randomUUID(); const payrollPay = () => run(f, () => operations.payPayrollFromBank(req(f,
        { bankAccountId: bank.id, businessDate: date, idempotencyKey: key }, { periodId: period })));
      const salary = await payrollPay(); assert.equal((await payrollPay()).id, salary.id);
      assert.equal(await ledgerBalance(f, '2100'), '0.00'); assert.equal(await ledgerBalance(f, '1120'), '-150.00');
      const final = await reports(f); assert.equal(final.income.totals.current.expense, '150.00');
      const rec = await run(f, () => operations.createBankReconciliation(req(f,
        { bankAccountId: bank.id, statementDate: date, statementBalance: '-150.00' })));
      assert.equal(rec.registeredMovements, 2); assert.equal(rec.difference, '0.00');
      for (const movement of rec.movements) await run(f, () => operations.matchBankMovement(req(f,
        { journalLineId: movement.journalLineId, bankDate: date, bankReference: 'P04-STATEMENT' }, { reconciliationId: rec.id })));
      assert.equal((await run(f, () => operations.closeBankReconciliation(req(f, {}, { reconciliationId: rec.id })))).status, 'RECONCILED');
      await reconcile(f);
      t.diagnostic('Tesorería E2E: gasto100 + nómina50 = resultados150; pagos banco150; AP0; banco conciliado, 2 líneas');
    });

    await t.test('U/V: DOP y USD siguen sus circuitos soportados; banco incompatible rechaza, informes separados', async () => {
      const f = await fixture('Monedas'); const dop = await open(f); const local = await loan(f);
      const date = await today(f);
      const dollarAccount = await run(f, async () => accounting.createAccount(req(f,
        { parentId: await account(f, '11'), code: '1121', name: 'Banco USD fixture', currencyRestriction: 'USD' })));
      const bankUSD = await run(f, () => operations.createBankAccount(req(f,
        { branchId: f.branchId, name: 'Banco USD fixture', currency: 'USD', glAccountId: dollarAccount.id })));
      const bankDOP = await run(f, async () => operations.createBankAccount(req(f,
        { branchId: f.branchId, name: 'Banco DOP fixture', currency: 'DOP', glAccountId: await account(f, '1120') })));
      const expense = await run(f, async () => operations.createExpense(req(f,
        { branchId: f.branchId, businessDate: date, currency: 'USD', description: 'Gasto USD fixture',
          expenseAccountId: await account(f, '5300'), payableAccountId: await account(f, '2100'),
          baseAmount: '3.00', idempotencyKey: randomUUID() })));
      await assert.rejects(run(f, () => operations.payExpenseFromBank(req(f,
        { bankAccountId: bankDOP.id, businessDate: date, idempotencyKey: randomUUID() }, { expenseId: expense.id }))),
        (error: { status: number }) => error.status === 422);
      await run(f, () => operations.payExpenseFromBank(req(f,
        { bankAccountId: bankUSD.id, businessDate: date, idempotencyKey: randomUUID() }, { expenseId: expense.id })));
      const d = await pay(f, body(local.id, 50, dop.id)); assert.equal(d.status, 201); await trace(f, d.body.id);
      assert.equal(await ledgerBalance(f, '1200', 'DOP'), '150.00');
      assert.equal(await ledgerBalance(f, '1121', 'USD'), '-3.00');
      assert.equal((await reports(f, 'DOP')).income.totals.current.expense, '0.00');
      assert.equal((await reports(f, 'USD')).income.totals.current.expense, '3.00');
      await reconcile(f);
    });

    await t.test('Z: IDs de préstamo/pago/recibo/sesión/asiento ajenos fallan y FK impide vínculo entre tenants', async () => {
      const a = await fixture('Tenant A'); const b = await fixture('Tenant B');
      const sa = await open(a); const sb = await open(b); const la = await loan(a); const lb = await loan(b);
      const pb = await pay(b, body(lb.id, 100, sb.id)); const fact = await trace(b, pb.body.id);
      assert.equal((await pay(a, body(lb.id, 100, sa.id))).status, 404);
      assert.equal((await voidPay(a, pb.body.id)).status, 404);
      await assert.rejects(pay(a, body(la.id, 100, sb.id)),
        (error: { code: string; status: number }) => error.status === 404 && error.code === 'CASH_SESSION_NOT_FOUND');
      await assert.rejects(run(a, () => closing.getEntryAudit(req(a, {}, { entryId: fact.journal_entry_id }))),
        (error: { status: number }) => error.status === 404);
      assert.equal((await q(a, 'SELECT count(*)::int AS n FROM payment_receipts WHERE payment_id=$1', [pb.body.id])).rows[0].n, 0);
      assert.equal((await q(a, 'SELECT count(*)::int AS n FROM accounting_events WHERE id=$1', [fact.event_id])).rows[0].n, 0);
      const pa = await pay(a, body(la.id, 1, sa.id)); assert.equal(pa.status, 201);
      const template = (await q(a, 'SELECT to_jsonb(p) AS value FROM payments p WHERE id=$1', [pa.body.id])).rows[0].value;
      const crossLinked = { ...template, id: randomUUID(), loan_id: lb.id,
        receipt_number: 'P04-IDOR', idempotency_key: randomUUID() };
      await assert.rejects(q(a, 'INSERT INTO payments SELECT (jsonb_populate_record(NULL::payments,$1::jsonb)).*',
        [JSON.stringify(crossLinked)]), (error: { code: string }) => error.code === '23503');
      assert.equal(await expected(a, sa.id), 100n); assert.equal(await expected(b, sb.id), 10000n);
      await reconcile(a); await reconcile(b);
    });
  });
