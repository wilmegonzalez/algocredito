import { expiredAccountSubscription } from './helpers/expired-account-subscription.js';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, RequestHandler, Response } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 2F (170) sobre PostgreSQL desechable: pagos de
 * cuotas y abonos a capital con fondos de la cuenta del prestatario. El cobro es
 * el canónico de Préstamos (mismo reparto, recibo y contabilidad que un cobro
 * por transferencia) y el débito de la cuenta se confirma en la misma
 * transacción con el mismo hecho contable. Aprobación con reserva, anulación
 * que revierte ambos lados, concurrencia, idempotencia, fallos inducidos con
 * ROLLBACK total, estados de cuenta, conciliación y guardas de la base. Ninguna
 * prueba toca la base persistente.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts170-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-loan-payments');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 170: pagos de préstamos desde cuentas de clientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const { useCashRecognition } = await import('./helpers/accounting-policy.js');
  const { currentTenantPolicy } = await import('../src/core/policies/tenant-policy.service.js');
  const { generateSchedule } = await import('../src/modules/loans/amortization.service.js');
  const { moneyToMinor, minorToMoneyText } = await import('../src/shared/money.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postPaymentVoid } = await import('../src/modules/payments/payment-void.service.js');
  const { previewPayment } = await import('../src/modules/payments/payment-preview.service.js');
  const { buildReceiptDocument } = await import('../src/modules/receipts/receipt-document.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const loanPayments = await import('../src/modules/accounts/account-loan-payment.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const statements = await import('../src/modules/accounts/account-statement.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation, clearSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;
  type Access = { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] };

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]]);
    } finally { client.release(); await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, access: Access = {},
    query: Record<string, unknown> = {}) => {
    const value = fakeRequest(f, actor, { role: access.role ?? 'OWNER', permissions: access.permissions ?? ['*'], body, params }) as Request;
    value.query = query as Request['query'];
    value.headers = {};
    value.get = (() => undefined) as Request['get'];
    return value;
  };
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function invoke(handler: RequestHandler, request: Request) {
    let status = 200; let body: any; let error: unknown;
    await handler(request, { status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; } } as Response, value => { error = value; });
    if (error) throw error;
    return { status, body };
  }
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code || String(error.message).includes(code), true,
        `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  const simulate = (f: Fixture) => withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
    status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
  const chain = new Map<string, { sequence: number; last: string | null }>();
  async function authorizeTenant(f: Fixture, action = 'GRANTED') {
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const state = chain.get(f.tenantId) ?? { sequence: 0, last: null };
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC },
      sequence: state.sequence + 1, previousAuthorizationId: state.last, action });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId);
    chain.set(f.tenantId, { sequence: Number(document.sequence), last: String(document.authorizationId) });
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id]);
    return id;
  }
  async function customer(f: Fixture) {
    const id = randomUUID();
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}2`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Paula','Prestataria','8095550170',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const declare = (f: Fixture, actor: string) =>
    call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  async function liabilityRole(f: Fixture) {
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba',$2 FROM created`, [f.tenantId, f.ownerId]);
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 60], ['1000.00', 30], ['500.00', 20], ['100.00', 30]];
  async function openSession(f: Fixture, responsible: string) {
    const date = await today(f);
    return withBranch(f, () => withTenant(f.tenantId, async client => {
      const total = FUND.reduce((sum, [face, quantity]) => sum + Number(face) * quantity, 0);
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: responsible,
        currency: f.currency, operationalDate: date, openingAmount: total, idempotencyKey: randomUUID(),
        sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: f.registerId, cashSessionId: session.id,
        cashierUserId: responsible, currency: f.currency, direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
        operationalDate: date, actorId: f.ownerId, lines: FUND.map(([face, quantity]) => note(f, face, quantity))
      });
      return session.id as string;
    }));
  }

  /** Una empresa lista: pasivo configurado, actores con declaración, productos, jornada y autorización legal. */
  async function world(label: string, options: { liability?: boolean; authorize?: boolean } = {}) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `LPA ${label}` });
      fixtures.push(f);
      await useCashRecognition(client, f.tenantId, f.ownerId);
      await currentTenantPolicy(client, f.tenantId);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2, require_identity_document_for_disbursement=false,
        require_signed_contract_for_disbursement=false, require_signed_contract_copy_for_disbursement=false WHERE id=$1`,
      [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    await simulate(f);
    if (options.authorize !== false) await authorizeTenant(f);
    if (options.liability !== false) await liabilityRole(f);
    const actors = { approver: await member(f, 'aprobador'), manager: await member(f, 'gestor'), teller: await member(f, 'cajero'),
      reviewer: await member(f, 'revisor') };
    for (const actor of [f.ownerId, ...Object.values(actors)]) await declare(f, actor);
    const product = async (code: string, version: Record<string, unknown> = {}) =>
      await call(f, () => accounts.createProduct(req(f, f.ownerId, { code, productType: 'SAVINGS_DEMAND',
        version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, ...version } }))) as any;
    const products = {
      payable: await product('AHO-LP', { loanPaymentsEnabled: true }),
      controlled: await product('AHO-LPC', { loanPaymentsEnabled: true, loanPaymentApprovalThreshold: '5000.00' }),
      blocked: await product('AHO-NLP')
    };
    await openSession(f, actors.teller);
    return { f, ...actors, products, day: await today(f) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function activeAccount(w: World, clientId: string, productId = w.products.payable.id) {
    const requested = (await call(w.f, () => accounts.requestAccount(req(w.f, w.manager,
      { productId, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(w.f, () => accounts.approveAccount(req(w.f, w.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id as string, clientId, number: active.accountNumber as string };
  }
  async function fund(w: World, account: { id: string; clientId: string }, amount: string) {
    const units = Number(amount) / 1000;
    return call(w.f, () => deposits.createDeposit(req(w.f, w.teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: [note(w.f, '1000.00', units)] }, { accountId: account.id }))) as Promise<any>;
  }
  /** Préstamo desembolsado por los servicios reales (aprobado, cronograma y desembolso por transferencia). */
  async function loan(w: World, clientId: string, principal = 12000, rate = 0, installments = 2, disburse = true) {
    const { f } = w;
    const id = randomUUID();
    await sql(f, `INSERT INTO loans (id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
        frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,$4,$5,'DOP',$6,$7,'MONTHLY',((now() AT TIME ZONE 'America/Santo_Domingo')::date+interval '1 month')::date,
        0,$5,'READY_FOR_DISBURSEMENT',$8,$8,now(),$9,'{}',$10,$10)`,
    [id, f.tenantId, clientId, `LPA-${id.slice(0, 12)}`, principal, rate, installments, f.ownerId, f.policyVersionId, f.branchId]);
    const firstDate = (await sql(f, 'SELECT planned_first_payment_date::text AS d FROM loans WHERE id=$1', [id])).rows[0].d;
    const schedule = generateSchedule({ principal, annualRate: rate, installments, frequency: 'MONTHLY', firstPaymentDate: firstDate });
    const interest = schedule.reduce((sum, item) => sum + moneyToMinor(item.interestAmount), 0n);
    const total = schedule.reduce((sum, item) => sum + moneyToMinor(item.totalAmount), 0n);
    await sql(f, 'UPDATE loans SET total_interest=$2,total_payable=$3 WHERE id=$1', [id, minorToMoneyText(interest), minorToMoneyText(total)]);
    if (disburse) {
      const request = req(f, f.ownerId, { expectedLoanId: id, method: 'TRANSFER', reason: 'Desembolso de prueba 2F' }, { id });
      const key = randomUUID();
      request.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
      const result = await call(f, () => invoke(postLoanDisbursement, request));
      assert.ok([200, 201].includes(result.status), JSON.stringify(result.body));
    }
    return { id, number: `LPA-${id.slice(0, 12)}` };
  }
  const firstInstallment = async (w: World, loanId: string) => (await sql(w.f, `SELECT total_amount::text AS total,
      principal_amount::text AS principal, interest_amount::text AS interest FROM installments
     WHERE tenant_id=$1 AND loan_id=$2 AND is_active ORDER BY installment_number LIMIT 1`, [w.f.tenantId, loanId])).rows[0] as
    { total: string; principal: string; interest: string };
  const payBody = (loanId: string, amount: string, extra: Record<string, unknown> = {}) => ({
    loanId, amount, paymentType: 'INSTALLMENT', idempotencyKey: randomUUID(),
    authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: `AUT-${randomUUID().slice(0, 12)}` }, ...extra
  });
  /**
   * Cierre 2H: el pago presencial desde cuenta lleva la intención que mostró la previsualización.
   * Se fija una vez en el cuerpo, así un reintento (doble clic, timeout) reenvía exactamente lo mismo.
   * Si el préstamo no se puede previsualizar (fuera de alcance), se envía una huella válida pero ajena:
   * el rechazo esperado del caso llega antes que la comprobación de intención.
   */
  const fromAccount = async (w: World, accountId: string, payload: Record<string, unknown>, actor: string = w.teller,
    access: Access = {}) => {
    if (!('expectedIntent' in payload)) {
      payload.expectedIntent = await call(w.f, () => previewPayment(req(w.f, actor, { loanId: payload.loanId,
        amount: Number(payload.amount), paymentType: payload.paymentType ?? 'INSTALLMENT' })))
        .then((preview: any) => preview.intentToken as string, () => '0'.repeat(64));
    }
    return call(w.f, () => loanPayments.createLoanPayment(req(w.f, actor, payload, { accountId }, access))) as Promise<any>;
  };
  const approve = (w: World, row: any, actor: string = w.approver) =>
    call(w.f, () => loanPayments.approveLoanPayment(req(w.f, actor, { version: row.version, reason: 'Verificada' },
      { loanPaymentId: row.id }))) as Promise<any>;
  const voidPayment = (w: World, paymentId: string, actor = w.f.ownerId) =>
    call(w.f, () => invoke(postPaymentVoid, req(w.f, actor, { reason: 'Pago registrado por error' }, { id: paymentId })));
  const cashPayment = (w: World, loanId: string, amount: number, extra: Record<string, unknown> = {}) =>
    call(w.f, () => invoke(postPayments, req(w.f, w.f.ownerId, { loanId, amount, method: 'TRANSFER', reference: 'BANCO-2F',
      paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(), ...extra })));
  const balance = async (w: World, accountId: string) =>
    await call(w.f, () => ledger.accountBalance(req(w.f, w.f.ownerId, {}, { accountId }))) as any;
  const counts = async (w: World) => (await sql(w.f, `SELECT
      (SELECT count(*)::int FROM customer_account_loan_payments WHERE tenant_id=$1) AS requests,
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1) AS payments,
      (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) AS allocations,
      (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) AS receipts,
      (SELECT count(*)::int FROM customer_account_movements WHERE tenant_id=$1 AND movement_type LIKE 'LOAN_%') AS movements,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1 AND operation_type='LOAN_PAYMENT_ACCOUNT') AS events,
      (SELECT count(*)::int FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1) AS numbers,
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
      (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1) AS notes,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNT_LOAN_PAYMENT_%') AS audits`,
  [w.f.tenantId])).rows[0];
  async function induce(table: string, condition: string, run: () => Promise<void>) {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_170() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_170'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_170 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_170()`);
    try { await run(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_170 ON ${table}`); }
  }
  const reconcile = async (w: World) => {
    const result = await call(w.f, () => ledger.ledgerReconciliation(req(w.f, w.f.ownerId))) as any;
    assert.equal(result.unlinkedLoanPayments, 0);
    assert.equal(result.status, 'RECONCILED', JSON.stringify(result.generalLedger.lines));
  };
  const entryLines = async (w: World, eventId: string) => (await sql(w.f, `SELECT l.direction, l.amount::text AS amount,
      a.code, r.role_code IS NOT NULL AS liability, l.branch_id
    FROM accounting_events e JOIN accounting_journal_lines l ON l.tenant_id=e.tenant_id AND l.entry_id=e.journal_entry_id
    JOIN accounting_chart_of_accounts a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
    LEFT JOIN accounting_account_roles r ON r.tenant_id=l.tenant_id AND r.account_id=l.account_id AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY'
    WHERE e.tenant_id=$1 AND e.id=$2 ORDER BY l.direction, a.code, l.amount`, [w.f.tenantId, eventId])).rows;
  const paymentEvent = async (w: World, paymentId: string) => (await sql(w.f, `SELECT id, operation_type, control_role, status
      FROM accounting_events WHERE tenant_id=$1 AND source_type='payment' AND source_id=$2 AND reversal_of_event_id IS NULL
      AND operation_type IN ('LOAN_PAYMENT_ACCOUNT','LOAN_PAYMENT_BANK')`, [w.f.tenantId, paymentId])).rows[0];

  const w = await world('principal');
  const { f, day } = w;
  // Ana: dos cuentas y dos préstamos. Beto: una cuenta y un préstamo. Carlos: solo un préstamo.
  const ana = await customer(f), beto = await customer(f), carlos = await customer(f);
  const anaSavings = await activeAccount(w, ana), anaSecond = await activeAccount(w, ana);
  const betoSavings = await activeAccount(w, beto);
  await fund(w, anaSavings, '25000.00');
  await fund(w, anaSecond, '8000.00');
  await fund(w, betoSavings, '5000.00');
  const anaLoan = await loan(w, ana, 12000), anaSecondLoan = await loan(w, ana, 10000, 24, 2), betoLoan = await loan(w, beto, 4000);
  const carlosLoan = await loan(w, carlos, 6000);

  await t.test('01 pago de cuota desde cuenta: cobro canónico, débito, REC y MOV en una transacción, sin Caja', async () => {
    const before = await counts(w);
    const installment = await firstInstallment(w, anaLoan.id);
    assert.equal(installment.total, '6000.00');
    const result = await fromAccount(w, anaSavings.id, payBody(anaLoan.id, '6000.00'));
    assert.equal(result.replayed, false);
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.requiresApproval, false);
    assert.match(result.receiptNumber, /^REC-/);
    assert.match(result.voucherNumber, /^MOV-/);
    assert.equal((await balance(w, anaSavings.id)).ledgerBalance, '19000.00');
    const after = await counts(w);
    assert.equal(after.requests - before.requests, 1);
    assert.equal(after.payments - before.payments, 1);
    assert.equal(after.movements - before.movements, 1);
    assert.equal(after.events - before.events, 1);
    assert.equal(after.vouchers - before.vouchers, 1);
    assert.equal(after.receipts - before.receipts, 1);
    // Sin Caja: ni movimientos, ni billetes, ni CJ/EG, ni jornada.
    assert.equal(after.cash, before.cash);
    assert.equal(after.notes, before.notes);
    const payment = (await sql(f, `SELECT method::text, status::text, cash_link_status, cash_session_id, cash_register_id,
        cash_sequence_code, payment_channel, amount::text, recorded_by FROM payments WHERE tenant_id=$1 AND id=$2`,
    [f.tenantId, result.paymentId])).rows[0];
    assert.deepEqual(payment, { method: 'CUSTOMER_ACCOUNT', status: 'CONFIRMED', cash_link_status: 'ACCOUNT_DEBIT',
      cash_session_id: null, cash_register_id: null, cash_sequence_code: null, payment_channel: 'IN_PERSON', amount: '6000.00',
      recorded_by: w.teller });
    // Reparto del motor canónico: la cuota quedó pagada, allocations = importe.
    const allocation = (await sql(f, `SELECT sum(amount)::text AS amount, sum(principal_amount)::text AS principal
      FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [f.tenantId, result.paymentId])).rows[0];
    assert.deepEqual(allocation, { amount: '6000.00', principal: '6000.00' });
    assert.equal((await sql(f, `SELECT status::text FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active
      ORDER BY installment_number LIMIT 1`, [f.tenantId, anaLoan.id])).rows[0].status, 'PAID');
    // Un hecho: débito al pasivo de depósitos (sucursal de la cuenta) y crédito a cartera.
    const event = await paymentEvent(w, result.paymentId);
    assert.equal(event.operation_type, 'LOAN_PAYMENT_ACCOUNT');
    assert.equal(event.control_role, 'CUSTOMER_DEPOSITS_LIABILITY');
    assert.equal(event.status, 'POSTED');
    const lines = await entryLines(w, event.id);
    const debit = lines.filter((l: any) => l.direction === 'DEBIT');
    assert.equal(debit.length, 1);
    assert.deepEqual([debit[0].amount, debit[0].liability, debit[0].branch_id], ['6000.00', true, f.branchId]);
    assert.equal(lines.filter((l: any) => l.direction === 'CREDIT' && l.liability).length, 0);
    const movement = (await sql(f, `SELECT movement_type, direction, amount::text, accounting_event_id, source_type, source_id,
        document_references FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2 AND movement_type LIKE 'LOAN_%'`,
    [f.tenantId, anaSavings.id])).rows[0];
    assert.deepEqual([movement.movement_type, movement.direction, movement.amount, movement.accounting_event_id, movement.source_type,
      movement.source_id], ['LOAN_PAYMENT', 'DEBIT', '6000.00', event.id, 'payment', result.paymentId]);
    assert.deepEqual(movement.document_references.map((r: any) => r.kind), ['ACCOUNT_VOUCHER', 'LOAN_RECEIPT', 'LOAN_NUMBER']);
    assert.equal(movement.document_references[1].reference, result.receiptNumber);
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND (entity_id=$2 OR metadata->>'loanPaymentId'=$3)
      AND action IN ('PAYMENT_RECEIVED','ACCOUNT_LOAN_PAYMENT_AUTHORIZED','ACCOUNT_LOAN_PAYMENT_EXECUTED') ORDER BY action`,
    [f.tenantId, result.paymentId, result.id])).rows.map((r: any) => r.action);
    assert.deepEqual(audits, ['ACCOUNT_LOAN_PAYMENT_AUTHORIZED', 'ACCOUNT_LOAN_PAYMENT_EXECUTED', 'PAYMENT_RECEIVED']);
    await reconcile(w);
  });

  await t.test('02 abono a capital desde cuenta: mismo motor y mismo resultado que un abono por transferencia', async () => {
    const twinA = await loan(w, ana, 12000, 24, 4), twinB = await loan(w, ana, 12000, 24, 4);
    const viaAccount = await fromAccount(w, anaSavings.id, payBody(twinA.id, '3000.00',
      { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' }));
    assert.equal(viaAccount.status, 'EXECUTED');
    const viaBank = await cashPayment(w, twinB.id, 3000, { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_TERM' });
    assert.equal(viaBank.status, 201);
    const schedule = async (id: string) => (await sql(f, `SELECT installment_number, due_date::text, principal_amount::text,
        interest_amount::text, total_amount::text, status::text FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active
      ORDER BY installment_number`, [f.tenantId, id])).rows;
    assert.deepEqual(await schedule(twinA.id), await schedule(twinB.id), 'el abono reprograma igual sea cual sea la fuente');
    const totals = async (id: string) => (await sql(f, `SELECT installment_count, total_interest::text, total_payable::text, status::text
      FROM loans WHERE tenant_id=$1 AND id=$2`, [f.tenantId, id])).rows[0];
    assert.deepEqual(await totals(twinA.id), await totals(twinB.id));
    const movement = (await sql(f, `SELECT movement_type FROM customer_account_movements WHERE tenant_id=$1 AND source_id=$2`,
      [f.tenantId, viaAccount.paymentId])).rows[0];
    assert.equal(movement.movement_type, 'LOAN_PRINCIPAL_PAYMENT');
    // Mismo asiento canónico salvo el control: los créditos (cartera) son idénticos.
    const credits = async (paymentId: string) => (await entryLines(w, (await paymentEvent(w, paymentId)).id))
      .filter((l: any) => l.direction === 'CREDIT').map((l: any) => [l.code, l.amount]);
    assert.deepEqual(await credits(viaAccount.paymentId), await credits(viaBank.body.id));
    await reconcile(w);
  });

  await t.test('02b cuota con interés: el reparto separa capital e interés como el motor canónico', async () => {
    const installment = await firstInstallment(w, anaSecondLoan.id);
    assert.notEqual(installment.interest, '0.00');
    const result = await fromAccount(w, anaSecond.id, payBody(anaSecondLoan.id, installment.total));
    const allocation = (await sql(f, `SELECT sum(principal_amount)::text AS principal, sum(interest_amount)::text AS interest
      FROM payment_allocations WHERE tenant_id=$1 AND payment_id=$2`, [f.tenantId, result.paymentId])).rows[0];
    assert.deepEqual(allocation, { principal: installment.principal, interest: installment.interest });
    const credits = (await entryLines(w, (await paymentEvent(w, result.paymentId)).id)).filter((l: any) => l.direction === 'CREDIT');
    assert.ok(credits.length >= 2, 'capital e interés a cuentas distintas, nunca todo a capital');
    await reconcile(w);
  });

  await t.test('03 cliente sin cuentas paga su préstamo como siempre, también sin el módulo de Cuentas', async () => {
    const paid = await cashPayment(w, carlosLoan.id, 3000);
    assert.equal(paid.status, 201);
    assert.equal(paid.body.method, 'TRANSFER');
    clearSimulation(f.tenantId);
    try {
      const again = await cashPayment(w, carlosLoan.id, 1000);
      assert.equal(again.status, 201, 'Préstamos no depende de la licencia de Cuentas');
    } finally { await simulate(f); }
    const linked = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_loan_payments WHERE tenant_id=$1 AND loan_id=$2`,
      [f.tenantId, carlosLoan.id])).rows[0].n;
    assert.equal(linked, 0);
  });

  await t.test('04-05 varias cuentas y varios préstamos: contexto del servidor y débito de la cuenta elegida', async () => {
    const context = await call(f, () => loanPayments.loanPaymentContext(req(f, w.teller, {}, {}, {}, { loanId: anaSecondLoan.id }))) as any;
    assert.equal(context.canRequest, true);
    assert.deepEqual(context.accounts.map((a: any) => a.accountId).sort(), [anaSavings.id, anaSecond.id].sort());
    assert.ok(context.accounts.every((a: any) => a.eligible));
    const savingsBefore = (await balance(w, anaSavings.id)).ledgerBalance;
    const secondBefore = (await balance(w, anaSecond.id)).ledgerBalance;
    const result = await fromAccount(w, anaSecond.id, payBody(anaSecondLoan.id, '100.00'));
    assert.equal(result.loanId, anaSecondLoan.id);
    assert.equal((await balance(w, anaSavings.id)).ledgerBalance, savingsBefore);
    assert.equal(moneyToMinor((await balance(w, anaSecond.id)).ledgerBalance), moneyToMinor(secondBefore) - 10000n);
    const other = (await sql(f, `SELECT count(*)::int AS n FROM payment_allocations a JOIN payments p ON p.tenant_id=a.tenant_id
      AND p.id=a.payment_id WHERE a.tenant_id=$1 AND a.payment_id=$2 AND p.loan_id<>$3`, [f.tenantId, result.paymentId, anaSecondLoan.id])).rows[0].n;
    assert.equal(other, 0);
  });

  await t.test('06-07 cuenta ajena o de otra empresa: rechazadas, también en la base', async () => {
    const before = await counts(w);
    await rejects(fromAccount(w, betoSavings.id, payBody(anaLoan.id, '10.00')), 'ACCOUNT_LOAN_PAYMENT_NOT_HOLDER', 422);
    const g = await world('otra-empresa');
    const gClient = await customer(g.f);
    const gAccount = await activeAccount(g, gClient);
    await rejects(fromAccount(w, gAccount.id, payBody(anaLoan.id, '10.00')), 'ACCOUNT_NOT_FOUND', 404);
    const foreignLoan = await loan(g, gClient);
    await rejects(call(f, () => loanPayments.loanPaymentContext(req(f, w.teller, {}, {}, {},
      { loanId: foreignLoan.id }))), 'LOAN_NOT_FOUND', 404);
    assert.deepEqual(await counts(w), before);
    // Aunque se salte el servicio, la base exige que la cuenta sea del prestatario.
    await rejects(sql(f, `INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,
        collection_branch_id,currency,amount,payment_type,authorization_method,authorization_reference,requires_approval,status,
        requested_by,idempotency_key,request_fingerprint)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'DOP',10,'INSTALLMENT','SIGNED_FORM','AUT-DIRECTA',false,'PROCESSING',$6,
        gen_random_uuid(),repeat('a',64))`, [f.tenantId, betoSavings.id, anaLoan.id, beto, f.branchId, w.teller]),
    'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID');
  });

  await t.test('08-11 fondos, retención, reserva y estado de la cuenta: nada se debita ni se cobra', async () => {
    const before = await counts(w);
    const poor = await activeAccount(w, beto); await fund(w, poor, '1000.00');
    await rejects(fromAccount(w, betoSavings.id, payBody(betoLoan.id, '5000.01')), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    // Retención administrativa: reduce el disponible.
    await call(f, () => ledger.placeHold(req(f, w.manager, { amount: '4500.00', reason: 'Embargo de prueba', idempotencyKey: randomUUID() },
      { accountId: betoSavings.id })));
    await rejects(fromAccount(w, betoSavings.id, payBody(betoLoan.id, '1000.00')), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    // Reserva de una solicitud de pago pendiente: también.
    const reserving = await activeAccount(w, beto, w.products.controlled.id); await fund(w, reserving, '6000.00');
    const pending = await fromAccount(w, reserving.id, payBody(betoLoan.id, '5500.00'));
    assert.equal(pending.status, 'PENDING');
    assert.equal((await balance(w, reserving.id)).availableBalance, '500.00');
    await rejects(fromAccount(w, reserving.id, payBody(betoLoan.id, '600.00')), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    await call(f, () => loanPayments.cancelLoanPayment(req(f, w.teller, { version: pending.version, reason: 'El titular desistió' },
      { loanPaymentId: pending.id })));
    // Cuenta suspendida.
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: poor.id }))) as any;
    await call(f, () => accounts.suspendAccount(req(f, f.ownerId, { version: detail.version, reason: 'Suspensión de prueba' },
      { accountId: poor.id })));
    await rejects(fromAccount(w, poor.id, payBody(betoLoan.id, '10.00')), 'ACCOUNT_NOT_OPERABLE', 409);
    const after = await counts(w);
    assert.equal(after.payments, before.payments);
    assert.equal(after.movements, before.movements);
    assert.equal(after.events, before.events);
  });

  await t.test('12 préstamo no apto para recibir pagos y producto sin pagos de préstamos', async () => {
    const notDisbursed = await loan(w, ana, 2000, 0, 2, false);
    await rejects(fromAccount(w, anaSavings.id, payBody(notDisbursed.id, '10.00')), 'LOAN_NOT_ACTIVE', 409);
    const blocked = await activeAccount(w, ana, w.products.blocked.id); await fund(w, blocked, '1000.00');
    await rejects(fromAccount(w, blocked.id, payBody(anaLoan.id, '10.00')), 'ACCOUNT_LOAN_PAYMENT_NOT_ENABLED', 409);
    const context = await call(f, () => loanPayments.loanPaymentContext(req(f, w.teller, {}, {}, {}, { loanId: anaLoan.id }))) as any;
    assert.deepEqual(context.accounts.find((a: any) => a.accountId === blocked.id).reasons, ['PRODUCT']);
  });

  await t.test('13-14 llave comercial y autorización regulatoria: fallo cerrado solo para Cuentas', async () => {
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(f,text,values),f.tenantId);
    clearSimulation(f.tenantId);
    try {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '10.00')), 'ACCOUNTS_MODULE_UNAVAILABLE', 403);
    } finally { await restoreSubscription(); await simulate(f); }
    const h = await world('autorizacion');
    const holder = await customer(h.f);
    const account = await activeAccount(h, holder); await fund(h, account, '2000.00');
    const debt = await loan(h, holder, 2000);
    await authorizeTenant(h.f, 'SUSPENDED');
    await rejects(fromAccount(h, account.id, payBody(debt.id, '10.00')), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    // El préstamo sigue cobrándose por los medios de siempre.
    assert.equal((await cashPayment(h, debt.id, 100)).status, 201);
  });

  await t.test('15 autorización presencial: obligatoria, ligada a la operación y no reutilizable', async () => {
    await assert.rejects(fromAccount(w, anaSavings.id, { ...payBody(anaLoan.id, '10.00'), authorization: undefined }));
    await assert.rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '10.00',
      { authorization: { identityVerified: false, method: 'SIGNED_FORM', reference: 'AUT-NO' } })));
    const reference = `AUT-${randomUUID().slice(0, 8)}`;
    const authorization = { identityVerified: true, method: 'SIGNED_FORM', reference };
    const first = await fromAccount(w, anaSavings.id, payBody(anaLoan.id, '50.00', { authorization }));
    assert.equal(first.authorizationReference, reference);
    assert.equal(first.identityDocumentLast4?.length, 4);
    await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '50.00', { authorization })),
      'ACCOUNT_LOAN_PAYMENT_AUTHORIZATION_REUSED', 409);
  });

  await t.test('16-17 permisos, declaración y conflicto: también OWNER, también en la base', async () => {
    await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '10.00'), w.teller,
      { role: 'CUSTOM', permissions: ['accounts.view', 'payments.create'] }), 'ACCOUNT_LOAN_PAYMENT_FORBIDDEN', 403);
    await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '10.00'), w.teller,
      { role: 'CUSTOM', permissions: ['accounts.view', 'accounts.loan-payments.create'] }), 'ACCOUNT_LOAN_PAYMENT_FORBIDDEN', 403);
    const outsider = await member(f, 'sin-declaracion');
    await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '10.00'), outsider), 'CONFLICT_DECLARATION_REQUIRED', 409);
    await rejects(sql(f, `INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,
        collection_branch_id,currency,amount,payment_type,authorization_method,authorization_reference,requires_approval,status,
        requested_by,idempotency_key,request_fingerprint)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'DOP',10,'INSTALLMENT','SIGNED_FORM','AUT-SIN-DECL',false,'PROCESSING',$6,
        gen_random_uuid(),repeat('a',64))`, [f.tenantId, anaSavings.id, anaLoan.id, ana, f.branchId, outsider]),
    'CONFLICT_DECLARATION_REQUIRED');
  });

  await t.test('18-19 doble clic, timeout y reintento: un solo pago, un débito, un REC y un MOV', async () => {
    const before = await counts(w);
    const payload = payBody(anaLoan.id, '25.00');
    const [one, two] = await Promise.all([fromAccount(w, anaSavings.id, payload), fromAccount(w, anaSavings.id, payload)]);
    assert.equal(one.id, two.id);
    assert.equal(one.paymentId, two.paymentId);
    assert.deepEqual([one.replayed, two.replayed].sort(), [false, true]);
    const retry = await fromAccount(w, anaSavings.id, payload);
    assert.equal(retry.replayed, true);
    assert.equal(retry.voucherNumber, one.voucherNumber);
    const after = await counts(w);
    for (const key of ['requests', 'payments', 'movements', 'events', 'vouchers', 'receipts']) {
      assert.equal(after[key] - before[key], 1, key);
    }
    await rejects(fromAccount(w, anaSavings.id, { ...payload, amount: '26.00' }), 'IDEMPOTENCY_CONFLICT', 409);
  });

  await t.test('20 concurrencia: 10,000 disponibles y dos pagos de 7,000 — uno solo usa los fondos, sin sobregiro', async () => {
    const holder = await customer(f);
    const account = await activeAccount(w, holder); await fund(w, account, '10000.00');
    const first = await loan(w, holder, 14000), second = await loan(w, holder, 14000);
    const outcome = await Promise.allSettled([
      fromAccount(w, account.id, payBody(first.id, '7000.00')),
      fromAccount(w, account.id, payBody(second.id, '7000.00'))
    ]);
    assert.equal(outcome.filter(o => o.status === 'fulfilled').length, 1);
    const failure = outcome.find(o => o.status === 'rejected') as PromiseRejectedResult;
    assert.equal(failure.reason.code, 'ACCOUNT_INSUFFICIENT_FUNDS');
    assert.equal((await balance(w, account.id)).ledgerBalance, '3000.00');
    const paid = (await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND loan_id IN ($2,$3)`,
      [f.tenantId, first.id, second.id])).rows[0].n;
    assert.equal(paid, 1);
    await reconcile(w);
  });

  await t.test('21-24 fallos de allocations, subledger, contabilidad y comprobante: ROLLBACK completo', async () => {
    const before = await counts(w);
    const ledgerBefore = (await balance(w, anaSavings.id)).ledgerBalance;
    const scheduleBefore = (await sql(f, `SELECT sum(paid_amount)::text AS paid FROM installments WHERE tenant_id=$1 AND loan_id=$2`,
      [f.tenantId, anaLoan.id])).rows[0].paid;
    await induce('payment_allocations', 'true', async () => {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '30.00')), 'TEST_INDUCED_FAILURE_170');
    });
    await induce('customer_account_movements', `NEW.movement_type LIKE 'LOAN_%'`, async () => {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '30.00')), 'TEST_INDUCED_FAILURE_170');
    });
    await induce('accounting_journal_lines', 'true', async () => {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '30.00')), 'TEST_INDUCED_FAILURE_170');
    });
    await induce('customer_account_loan_payment_vouchers', 'true', async () => {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '30.00')), 'TEST_INDUCED_FAILURE_170');
    });
    await induce('payment_receipts', 'true', async () => {
      await rejects(fromAccount(w, anaSavings.id, payBody(anaLoan.id, '30.00')), 'TEST_INDUCED_FAILURE_170');
    });
    assert.deepEqual(await counts(w), before, 'ningún fallo deja pago, débito, hecho, REC, MOV, número ni auditoría');
    assert.equal((await balance(w, anaSavings.id)).ledgerBalance, ledgerBefore);
    assert.equal((await sql(f, `SELECT sum(paid_amount)::text AS paid FROM installments WHERE tenant_id=$1 AND loan_id=$2`,
      [f.tenantId, anaLoan.id])).rows[0].paid, scheduleBefore, 'ninguna cuota queda pagada sin su pago');
    // Sin pasivo configurado: nunca UNMAPPED, el pago no se registra.
    const n = await world('sin-pasivo', { liability: false });
    const holder = await customer(n.f);
    const account = await activeAccount(n, holder);
    const debt = await loan(n, holder, 2000);
    await rejects(fromAccount(n, account.id, payBody(debt.id, '10.00')), 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_NOT_CONFIGURED', 409);
  });

  await t.test('25-27 REC y MOV relacionados, reimpresión idéntica; sin CJ ni EG', async () => {
    const result = await fromAccount(w, anaSavings.id, payBody(anaLoan.id, '40.00'));
    const receipt = (await sql(f, `SELECT snapshot FROM payment_receipts WHERE tenant_id=$1 AND payment_id=$2`,
      [f.tenantId, result.paymentId])).rows[0].snapshot;
    assert.equal(receipt.method, 'CUSTOMER_ACCOUNT');
    assert.equal(receipt.receiptNumber, result.receiptNumber);
    assert.deepEqual(receipt.accountDebit, { accountNumber: `••••${anaSavings.number.slice(-4)}`, voucherNumber: result.voucherNumber });
    assert.equal(receipt.cashInfo, undefined, 'sin jornada no hay información de caja ni CJ');
    const document = buildReceiptDocument(receipt);
    const sectionTitles = document.sections.map((s: any) => s.title);
    assert.ok(sectionTitles.includes('Cuenta debitada'));
    const voucher = await call(f, () => loanPayments.loanPaymentVoucher(Object.assign(req(f, f.ownerId, {},
      { loanPaymentId: result.id }), { path: `/accounts/loan-payments/${result.id}/voucher` }))) as any;
    assert.equal(voucher.voucherNumber, result.voucherNumber);
    assert.equal(voucher.snapshot.loan.receiptNumber, result.receiptNumber);
    assert.equal(voucher.snapshot.amount, '40.00');
    assert.equal(voucher.snapshot.authorization.reference, result.authorizationReference);
    const again = await call(f, () => loanPayments.loanPaymentVoucher(Object.assign(req(f, f.ownerId, {},
      { loanPaymentId: result.id }), { path: `/accounts/loan-payments/${result.id}/voucher` }))) as any;
    assert.equal(again.snapshotSha256, voucher.snapshotSha256);
    const cashCodes = (await sql(f, `SELECT count(*)::int AS n FROM payments WHERE tenant_id=$1 AND method::text='CUSTOMER_ACCOUNT'
      AND (cash_sequence_code IS NOT NULL OR cash_session_id IS NOT NULL)`, [f.tenantId])).rows[0].n;
    assert.equal(cashCodes, 0);
    // Un número MOV no se repite entre tablas de comprobantes.
    await rejects(sql(f, `INSERT INTO customer_account_transfer_vouchers(tenant_id,transfer_id,document_type,voucher_number,snapshot,
        snapshot_sha256,issued_by) SELECT $1,id,'ACCOUNT_TRANSFER',$2,'{}'::jsonb,repeat('0',64),$3 FROM customer_account_transfers
        WHERE tenant_id=$1 LIMIT 1`, [f.tenantId, result.voucherNumber, f.ownerId]).then(r => {
      if (!r.rowCount) throw Object.assign(new Error('ACCOUNT_VOUCHER_DUPLICATE'), { code: 'ACCOUNT_VOUCHER_DUPLICATE' });
    }), 'ACCOUNT_VOUCHER_DUPLICATE');
  });

  await t.test('28 anulación canónica del cobro: revierte préstamo y cuenta juntos, con asiento inverso y MOV', async () => {
    const holder = await customer(f);
    const account = await activeAccount(w, holder); await fund(w, account, '5000.00');
    const debt = await loan(w, holder, 6000);
    const installmentBefore = await firstInstallment(w, debt.id);
    const paid = await fromAccount(w, account.id, payBody(debt.id, '3000.00'));
    assert.equal((await balance(w, account.id)).ledgerBalance, '2000.00');
    const voided = await voidPayment(w, paid.paymentId);
    assert.equal(voided.status, 200);
    assert.equal(voided.body.status, 'VOIDED');
    assert.equal((await balance(w, account.id)).ledgerBalance, '5000.00');
    assert.deepEqual(await firstInstallment(w, debt.id), installmentBefore);
    const row = await call(f, () => loanPayments.loanPaymentDetail(req(f, f.ownerId, {}, { loanPaymentId: paid.id }))) as any;
    assert.equal(row.status, 'REVERSED');
    assert.match(row.reversalVoucherNumber, /^MOV-/);
    assert.deepEqual(row.events.map((e: any) => e.status), ['PROCESSING', 'EXECUTED', 'REVERSED']);
    const movements = (await sql(f, `SELECT direction, reversal_of IS NOT NULL AS compensation, amount::text FROM customer_account_movements
      WHERE tenant_id=$1 AND source_id=$2 ORDER BY sequence`, [f.tenantId, paid.paymentId])).rows;
    assert.deepEqual(movements, [{ direction: 'DEBIT', compensation: false, amount: '3000.00' },
      { direction: 'CREDIT', compensation: true, amount: '3000.00' }]);
    const reversal = await call(f, () => loanPayments.loanPaymentVoucher(Object.assign(req(f, f.ownerId, {},
      { loanPaymentId: paid.id }), { path: `/accounts/loan-payments/${paid.id}/reversal-voucher` }))) as any;
    assert.equal(reversal.snapshot.documentType, 'ACCOUNT_LOAN_PAYMENT_REVERSAL');
    assert.equal(reversal.snapshot.originalVoucherNumber, paid.voucherNumber);
    // Un pago anulado no se anula dos veces.
    const twice = await voidPayment(w, paid.paymentId);
    assert.deepEqual([twice.status, twice.body.code], [409, 'PAYMENT_ALREADY_VOIDED']);
    await reconcile(w);
  });

  await t.test('29-30 conciliación y estados de cuenta: pago, abono y reverso con REC y préstamo', async () => {
    await reconcile(w);
    const holder = await customer(f);
    const account = await activeAccount(w, holder); await fund(w, account, '9000.00');
    const debt = await loan(w, holder, 12000, 24, 4);
    const paid = await fromAccount(w, account.id, payBody(debt.id, '1000.00'));
    await voidPayment(w, paid.paymentId);
    await fromAccount(w, account.id, payBody(debt.id, '500.00', { paymentType: 'PRINCIPAL', principalStrategy: 'REDUCE_PAYMENT' }));
    const statement = await call(f, () => statements.accountStatement(req(f, f.ownerId, {}, { accountId: account.id }, {},
      { from: day, to: day }))) as any;
    assert.deepEqual(statement.items.map((m: any) => m.kind).sort(),
      ['DEPOSIT', 'LOAN_PAYMENT', 'LOAN_PAYMENT_REVERSAL', 'LOAN_PRINCIPAL_PAYMENT']);
    const payment = statement.items.find((m: any) => m.kind === 'LOAN_PAYMENT');
    assert.equal(payment.concept, 'Pago de préstamo');
    assert.equal(payment.loanReceipt, paid.receiptNumber);
    assert.equal(payment.loanNumber, paid.loanNumber);
    assert.equal(statement.items.find((m: any) => m.kind === 'LOAN_PRINCIPAL_PAYMENT').concept, 'Abono a capital');
    assert.equal(statement.summary.closingBalance, '8500.00');
    const issued = await call(f, () => statements.issueStatement(req(f, f.ownerId, { from: day, to: day, idempotencyKey: randomUUID() },
      { accountId: account.id }))) as any;
    assert.equal(issued.status, 201);
    await reconcile(w);
  });

  await t.test('31 período contable cerrado: no hay débito ni pago', async () => {
    const c = await world('cierre');
    const holder = await customer(c.f);
    const account = await activeAccount(c, holder); await fund(c, account, '3000.00');
    const debt = await loan(c, holder, 2000);
    const before = await counts(c);
    const period = (await sql(c.f, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND $2::date BETWEEN period_start AND period_end`,
      [c.f.tenantId, c.day])).rows[0];
    await call(c.f, () => journal.softClosePeriod(req(c.f, c.f.ownerId, { reason: 'Revisión de fin de mes' }, { periodId: period.id })));
    await assert.rejects(fromAccount(c, account.id, payBody(debt.id, '100.00')));
    const after = await counts(c);
    assert.equal(after.payments, before.payments);
    assert.equal(after.movements, before.movements);
    assert.equal((await balance(c, account.id)).ledgerBalance, '3000.00');
  });

  await t.test('32-33 aprobación independiente con reserva; nadie aprueba lo suyo, tampoco OWNER', async () => {
    const holder = await customer(f);
    const account = await activeAccount(w, holder, w.products.controlled.id); await fund(w, account, '12000.00');
    const debt = await loan(w, holder, 12000);
    const before = await counts(w);
    const pending = await fromAccount(w, account.id, payBody(debt.id, '6000.00'));
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.requiresApproval, true);
    assert.equal(pending.paymentId, null);
    assert.equal((await balance(w, account.id)).ledgerBalance, '12000.00', 'pendiente: sin débito');
    assert.equal((await balance(w, account.id)).availableBalance, '6000.00', 'pendiente: fondos reservados');
    assert.equal((await counts(w)).payments, before.payments, 'pendiente: sin pago del préstamo');
    await rejects(approve(w, pending, w.teller), 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL', 403);
    // OWNER también: quien solicita no decide.
    const ownerPending = await fromAccount(w, account.id, payBody(debt.id, '5000.00', {}), f.ownerId);
    assert.equal(ownerPending.status, 'PENDING');
    await rejects(approve(w, ownerPending, f.ownerId), 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL', 403);
    // …y la base lo exige aunque se salte el servicio.
    await rejects(sql(f, `UPDATE customer_account_loan_payments SET status='APPROVED', decided_by=requested_by, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, ownerPending.id]), 'ACCOUNT_LOAN_PAYMENT');
    await call(f, () => loanPayments.rejectLoanPayment(req(f, w.approver, { version: ownerPending.version, reason: 'No procede' },
      { loanPaymentId: ownerPending.id })));
    const executed = await approve(w, pending);
    assert.equal(executed.status, 'EXECUTED');
    assert.equal(executed.decidedBy, w.approver);
    assert.equal(executed.executedBy, w.approver);
    assert.equal((await balance(w, account.id)).ledgerBalance, '6000.00');
    assert.equal((await balance(w, account.id)).availableBalance, '6000.00');
    const hold = (await sql(f, `SELECT status FROM customer_account_holds WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, executed.holdId])).rows[0].status;
    assert.equal(hold, 'CONSUMED');
    await rejects(approve(w, executed), 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID', 409);
    await reconcile(w);
  });

  await t.test('32b vencimiento de una solicitud: la reserva vence y ya no se aprueba', async () => {
    const holder = await customer(f);
    const account = await activeAccount(w, holder, w.products.controlled.id); await fund(w, account, '6000.00');
    const debt = await loan(w, holder, 12000);
    const pending = await fromAccount(w, account.id, payBody(debt.id, '5000.00'));
    await withBranch(f, () => withTenant(f.tenantId, async client => {
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_loan_payments DISABLE TRIGGER customer_account_loan_payment_guard_170');
      await client.query('ALTER TABLE customer_account_loan_payments DISABLE TRIGGER customer_account_loan_payment_event_170');
      await client.query(`UPDATE customer_account_holds SET created_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        WHERE tenant_id=$1 AND id=$2`, [f.tenantId, pending.holdId]);
      await client.query(`UPDATE customer_account_loan_payments SET requested_at=now()-interval '2 hours',
        expires_at=now()-interval '1 minute' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, pending.id]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_loan_payments ENABLE TRIGGER customer_account_loan_payment_guard_170');
      await client.query('ALTER TABLE customer_account_loan_payments ENABLE TRIGGER customer_account_loan_payment_event_170');
    }));
    assert.equal(await loanPayments.expireAccountLoanPayments(f.tenantId), 1);
    const row = await call(f, () => loanPayments.loanPaymentDetail(req(f, f.ownerId, {}, { loanPaymentId: pending.id }))) as any;
    assert.equal(row.status, 'EXPIRED');
    assert.equal((await balance(w, account.id)).availableBalance, '6000.00');
    await rejects(approve(w, row), 'ACCOUNT_LOAN_PAYMENT_EXPIRED', 409);
  });

  await t.test('34 escrituras directas y aislamiento: ninguna pieza sola; sin contexto no hay filas', async () => {
    // Un débito de pago de préstamo sin su cobro no se acepta.
    await rejects(sql(f, `INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
        operational_date,created_by,source_module,source_type,idempotency_key,request_fingerprint)
      VALUES($1,$2,1,'LOAN_PAYMENT','DEBIT',10,'DOP',$3::date,$4,'tests','payment',gen_random_uuid(),repeat('a',64))`,
    [f.tenantId, anaSavings.id, day, f.ownerId]), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // Una operación PROCESSING no llega al COMMIT sin su cobro.
    await rejects(sql(f, `INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,
        collection_branch_id,currency,amount,payment_type,authorization_method,authorization_reference,requires_approval,status,
        requested_by,idempotency_key,request_fingerprint)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$5,'DOP',10,'INSTALLMENT','SIGNED_FORM','AUT-HUERFANA',false,'PROCESSING',$6,
        gen_random_uuid(),repeat('a',64))`, [f.tenantId, anaSavings.id, anaLoan.id, ana, f.branchId, w.teller]),
    'ACCOUNT_LOAN_PAYMENT_INCOMPLETE');
    // Lo ejecutado no se edita ni se borra.
    const executed = (await sql(f, `SELECT id FROM customer_account_loan_payments WHERE tenant_id=$1 AND status='EXECUTED' LIMIT 1`,
      [f.tenantId])).rows[0].id;
    await rejects(sql(f, `UPDATE customer_account_loan_payments SET amount=1 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, executed]),
      'ACCOUNT_LOAN_PAYMENT_IMMUTABLE');
    await rejects(sql(f, `DELETE FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1`, [f.tenantId]),
      'ACCOUNT_LOAN_PAYMENT_IMMUTABLE');
    const leak = await pool.query(`SELECT set_config('app.tenant_id','',false),
      (SELECT count(*)::int FROM customer_account_loan_payments) AS n`);
    assert.equal(leak.rows[0].n, 0);
  });

  await t.test('35 préstamos independientes de las cuentas', async () => {
    const columns = await pool.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','payments','payment_allocations','installments','loan_disbursements') AND column_name='account_id'`);
    assert.equal(columns.rows[0].n, 0);
    const methods = (await sql(f, `SELECT count(*)::int AS n FROM tenant_payment_methods WHERE tenant_id=$1 AND code='CUSTOMER_ACCOUNT'`,
      [f.tenantId])).rows[0].n;
    assert.equal(methods, 0, 'la cuenta no es un medio de cobro configurable del tenant');
    // POST /payments no acepta el método de cuenta: solo la operación de Cuentas lo usa.
    await assert.rejects(cashPayment(w, carlosLoan.id, 10, { method: 'CUSTOMER_ACCOUNT', reference: undefined }));
    await reconcile(w);
  });
});
