import { expiredAccountSubscription } from './helpers/expired-account-subscription.js';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 2C (164) sobre PostgreSQL desechable: retiro en
 * efectivo integrado con Caja (jornada, billetes con existencias, EG global),
 * Contabilidad (débito pasivo de depósitos, crédito caja del cajero), reserva
 * operativa con aprobación independiente, subledger CASH_WITHDRAWAL,
 * comprobante MOV y auditoría, en una sola transacción.
 *
 * Los fallos intermedios y el vencimiento se inducen solo en esta base
 * desechable (disparadores y ajustes creados y retirados por la prueba).
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts164-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-withdrawals');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 164: retiros en efectivo de cuentas de clientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation, clearSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  const induced = ['customer_account_movements', 'accounting_journal_lines', 'cash_denomination_movements',
    'customer_account_withdrawal_vouchers'];
  t.after(async () => {
    const client = await pool.connect();
    try {
      for (const table of induced) await client.query(`DROP TRIGGER IF EXISTS zz_test_fail_164 ON ${table}`);
      await client.query('DROP FUNCTION IF EXISTS zz_test_fail_164()');
      for (const f of fixtures) await purgeTenant(client, f.tenantId);
      await client.query('DELETE FROM users WHERE id=ANY($1::uuid[])',
        [[...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]]);
    } finally { client.release(); await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code, true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string, authorize = true) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `RET ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    const f = fixtures.at(-1)!;
    await simulate(f);
    if (authorize) await authorizeTenant(f);
    return f;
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
      VALUES ($1,$2,'Rafael','Retirante','8095550164',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const declare = (f: Fixture, actor: string, body: Record<string, unknown> = { statement: 'NO_RELEVANT_RELATIONSHIPS' }) =>
    call(f, () => identity.submitDeclaration(req(f, actor, body)));
  async function liabilityRole(f: Fixture) {
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba',$2 FROM created`, [f.tenantId, f.ownerId]);
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 10], ['1000.00', 10], ['500.00', 10], ['100.00', 30], ['50.00', 10], ['10.00', 20]];
  async function openSession(f: Fixture, responsible: string, fund = FUND) {
    const date = await today(f);
    return withBranch(f, () => withTenant(f.tenantId, async client => {
      await client.query(`UPDATE cash_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP
        WHERE tenant_id=$1 AND cash_register_id=$2 AND status IN ('PENDING_FUNDING','OPEN','REOPENED')`, [f.tenantId, f.registerId]);
      const total = fund.reduce((sum, [face, quantity]) => sum + Number(face) * quantity, 0);
      const session = await cashRepository.openSession(client, {
        tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: responsible,
        currency: f.currency, operationalDate: date, openingAmount: total, idempotencyKey: randomUUID(),
        sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}`
      });
      await denominations.recordDenominationMovements(client, {
        tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: f.registerId, cashSessionId: session.id,
        cashierUserId: responsible, currency: f.currency, direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(),
        operationalDate: date, actorId: f.ownerId, lines: fund.map(([face, quantity]) => note(f, face, quantity))
      });
      return session.id as string;
    }));
  }

  // Empresa principal: productos, aprobadores, cajero y pasivo configurado.
  const f = await fixture('principal');
  await liabilityRole(f);
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'cajero');
  for (const actor of [f.ownerId, approver, manager, teller]) await declare(f, actor);
  const product = async (target: Fixture, code: string, version: Record<string, unknown> = {}) =>
    await call(target, () => accounts.createProduct(req(target, target.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, ...version } }))) as any;
  const direct = await product(f, 'AHO-RD');
  const controlled = await product(f, 'AHO-RC', { dualControlThreshold: '5000.00' });
  const limited = await product(f, 'AHO-RL', { maxWithdrawalPerOperation: '800.00', maxWithdrawalPerDay: '1000.00' });
  async function activeAccount(target = f, prod = direct.id, actors = { manager, approver }) {
    const clientId = await customer(target);
    const requested = (await call(target, () => accounts.requestAccount(req(target, actors.manager,
      { productId: prod, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(target, () => accounts.approveAccount(req(target, actors.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id as string, clientId, number: active.accountNumber as string, version: active.version as number };
  }
  const lines = (target: Fixture, items: Array<[string, number]>) => items.map(([face, quantity]) => note(target, face, quantity));
  async function fund(account: { id: string; clientId: string }, amount: string, received: Array<[string, number]>, target = f, actor = teller) {
    return call(target, () => deposits.createDeposit(req(target, actor, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: lines(target, received) }, { accountId: account.id }))) as Promise<any>;
  }
  /** Productos con doble control: los depósitos van por debajo del umbral (4,000 por depósito). */
  async function fundBelowThreshold(account: { id: string; clientId: string }, chunks: number, target = f, actor = teller) {
    for (let i = 0; i < chunks; i += 1) await fund(account, '4000.00', [['2000.00', 2]], target, actor);
  }
  const wbody = (clientId: string, amount: string, delivered: Array<[string, number]> = [], extra: Record<string, unknown> = {}, target = f) => ({
    holderClientId: clientId, amount, idempotencyKey: randomUUID(), deliveredLines: lines(target, delivered), ...extra
  });
  const withdraw = (account: string, payload: Record<string, unknown>, actor = teller, target = f) =>
    call(target, () => withdrawals.createWithdrawal(req(target, actor, payload, { accountId: account }))) as Promise<any>;
  const approve = (w: { id: string; version: number }, actor = approver, target = f) =>
    call(target, () => withdrawals.approveWithdrawal(req(target, actor, { version: w.version }, { withdrawalId: w.id }))) as Promise<any>;
  const reject = (w: { id: string; version: number }, reason: string, actor = approver, target = f) =>
    call(target, () => withdrawals.rejectWithdrawal(req(target, actor, { version: w.version, reason }, { withdrawalId: w.id }))) as Promise<any>;
  const cancel = (w: { id: string; version: number }, reason: string, actor = teller, target = f) =>
    call(target, () => withdrawals.cancelWithdrawal(req(target, actor, { version: w.version, reason }, { withdrawalId: w.id }))) as Promise<any>;
  const execute = (w: { id: string; version: number }, delivered: Array<[string, number]>, actor = teller,
    extra: Record<string, unknown> = {}, target = f) =>
    call(target, () => withdrawals.executeWithdrawal(req(target, actor, { version: w.version, idempotencyKey: randomUUID(),
      deliveredLines: lines(target, delivered), ...extra }, { withdrawalId: w.id }))) as Promise<any>;
  const counts = async (target = f) => (await sql(target, `SELECT
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1 AND movement_type='CUSTOMER_ACCOUNT_WITHDRAWAL') AS cash,
      (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1 AND source_type='CUSTOMER_ACCOUNT_WITHDRAWAL') AS notes,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_WITHDRAWAL') AS events,
      (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_WITHDRAWAL') AS entries,
      (SELECT count(*)::int FROM customer_account_movements WHERE tenant_id=$1 AND movement_type='CASH_WITHDRAWAL') AS debits,
      (SELECT count(*)::int FROM customer_account_withdrawals WHERE tenant_id=$1) AS withdrawals,
      (SELECT count(*)::int FROM customer_account_withdrawals WHERE tenant_id=$1 AND status='EXECUTED') AS executed,
      (SELECT count(*)::int FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM customer_account_holds WHERE tenant_id=$1 AND source_type='customer_account_withdrawal') AS reserves,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module IN ('CASH_EGRESS','ACCOUNT_VOUCHER')) AS numbers,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNT_WITHDRAWAL_%') AS audits`, [target.tenantId])).rows[0];
  const balances = async (accountId: string, target = f) =>
    await call(target, () => ledger.accountBalance(req(target, f.ownerId, {}, { accountId }))) as any;
  async function induce(table: string, condition: string, run: () => Promise<void>) {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_164() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_164'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_164 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_164()`);
    try { await run(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_164 ON ${table}`); }
  }
  /** Solo en la base desechable: adelanta el vencimiento de una solicitud y su reserva. */
  async function ageRequest(target: Fixture, withdrawalId: string) {
    await withBranch(target, () => withTenant(target.tenantId, async client => {
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_withdrawals DISABLE TRIGGER customer_account_withdrawal_update_guard_164');
      await client.query(`UPDATE customer_account_holds h SET created_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        FROM customer_account_withdrawals w WHERE w.tenant_id=$1 AND w.id=$2 AND h.tenant_id=w.tenant_id AND h.id=w.hold_id`,
      [target.tenantId, withdrawalId]);
      await client.query(`UPDATE customer_account_withdrawals SET requested_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        WHERE tenant_id=$1 AND id=$2`, [target.tenantId, withdrawalId]);
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_withdrawals ENABLE TRIGGER customer_account_withdrawal_update_guard_164');
    }));
  }

  await openSession(f, teller);
  const main = await activeAccount();
  await fund(main, '20000.00', [['2000.00', 10]]);
  const big = await activeAccount(f, controlled.id);
  await fundBelowThreshold(big, 8);

  await t.test('01 retiro exitoso: EG, billetes, asiento, débito, comprobante y auditoría juntos', async () => {
    const before = await counts();
    const result = await withdraw(main.id, wbody(main.clientId, '1500.00', [['1000.00', 1], ['500.00', 1]]));
    assert.equal(result.replayed, false);
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.requiresApproval, false);
    assert.equal(result.amount, '1500.00');
    assert.match(result.cashOperationCode, /^EG-\d{6}$/);
    assert.match(result.voucherNumber, /^MOV-\d{4}-\d{6}$/);
    const balance = await balances(main.id);
    assert.equal(balance.ledgerBalance, '18500.00');
    assert.equal(balance.availableBalance, '18500.00');
    const after = await counts();
    for (const key of ['cash', 'events', 'entries', 'debits', 'withdrawals', 'executed', 'vouchers', 'audits']) {
      assert.equal(after[key] - before[key], 1, key);
    }
    assert.equal(after.notes - before.notes, 2);
    assert.equal(after.numbers - before.numbers, 2, 'un EG y un MOV');
    assert.equal(after.reserves, before.reserves, 'sin reserva en el retiro directo');
    const entry = (await sql(f, `SELECT l.direction, l.amount::text, c.account_type,
        CASE WHEN EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id
               AND r.status='ACTIVE' AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY') THEN 'CUSTOMER_DEPOSITS_LIABILITY'
             WHEN EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id
               AND r.status='ACTIVE' AND r.role_code='CASHIER_CASH_CONTROL') THEN 'CASHIER_CASH_CONTROL' END AS role_code
        FROM accounting_journal_lines l JOIN accounting_chart_of_accounts c ON c.tenant_id=l.tenant_id AND c.id=l.account_id
       WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.direction DESC`, [f.tenantId, result.journalEntryId])).rows;
    assert.deepEqual(entry.map((l: any) => [l.direction, l.amount, l.role_code, l.account_type]), [
      ['DEBIT', '1500.00', 'CUSTOMER_DEPOSITS_LIABILITY', 'LIABILITY'], ['CREDIT', '1500.00', 'CASHIER_CASH_CONTROL', 'ASSET']]);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM accounting_journal_lines l JOIN accounting_chart_of_accounts c
        ON c.tenant_id=l.tenant_id AND c.id=l.account_id WHERE l.tenant_id=$1 AND l.entry_id=$2 AND c.account_type='EXPENSE'`,
    [f.tenantId, result.journalEntryId])).rows[0].n, 0, 'nunca gasto');
    const movement = (await sql(f, `SELECT direction, movement_type, sequence_code FROM cash_movements WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, result.cashMovementId])).rows[0];
    assert.deepEqual([movement.direction, movement.movement_type, movement.sequence_code],
      ['OUTFLOW', 'CUSTOMER_ACCOUNT_WITHDRAWAL', result.cashOperationCode]);
    const audit = (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_WITHDRAWAL_EXECUTED'
       AND metadata->>'withdrawalId'=$2`, [f.tenantId, result.id])).rows[0].metadata;
    assert.equal(audit.voucherNumber, result.voucherNumber);
    assert.equal(audit.cashOperationCode, result.cashOperationCode);
  });

  await t.test('02 saldo insuficiente: el retiro no supera el disponible y no deja rastro', async () => {
    const poor = await activeAccount();
    await fund(poor, '300.00', [['100.00', 3]]);
    const before = await counts();
    await rejects(withdraw(poor.id, wbody(poor.clientId, '500.00', [['500.00', 1]])), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    assert.deepEqual(await counts(), before);
    assert.equal((await balances(poor.id)).ledgerBalance, '300.00');
  });

  await t.test('03 concurrencia: 10,000 disponibles y dos retiros de 7,000 a la vez: uno pasa, saldo 3,000', async () => {
    const pair = await activeAccount();
    await fund(pair, '10000.00', [['2000.00', 5]]);
    const results = await Promise.allSettled([
      withdraw(pair.id, wbody(pair.clientId, '7000.00', [['2000.00', 3], ['1000.00', 1]])),
      withdraw(pair.id, wbody(pair.clientId, '7000.00', [['2000.00', 3], ['1000.00', 1]]))
    ]);
    const ok = results.filter(r => r.status === 'fulfilled');
    const failed = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(ok.length, 1);
    assert.equal(failed.length, 1);
    assert.equal(failed[0]!.reason.message, 'ACCOUNT_INSUFFICIENT_FUNDS');
    const balance = await balances(pair.id);
    assert.equal(balance.ledgerBalance, '3000.00');
    assert.equal(balance.availableBalance, '3000.00');
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_withdrawals WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, pair.id])).rows[0].n, 1);
  });

  let pending: any;
  await t.test('04 retiro con reserva: la solicitud reserva fondos sin efectivo, EG, asiento ni débito', async () => {
    const before = await counts();
    const balanceBefore = await balances(big.id);
    pending = await withdraw(big.id, wbody(big.clientId, '6000.00'));
    assert.equal(pending.status, 'PENDING_APPROVAL');
    assert.equal(pending.requiresApproval, true);
    assert.equal(pending.approvalThreshold, '5000.00');
    assert.ok(pending.holdId);
    assert.equal(pending.cashOperationCode, null);
    const after = await counts();
    for (const key of ['cash', 'notes', 'events', 'entries', 'debits', 'executed', 'vouchers']) assert.equal(after[key], before[key], key);
    assert.equal(after.reserves - before.reserves, 1);
    assert.equal(after.numbers, before.numbers, 'sin EG ni MOV');
    const balance = await balances(big.id);
    assert.equal(balance.ledgerBalance, balanceBefore.ledgerBalance, 'el contable no cambia');
    assert.equal(balance.heldBalance, '6000.00');
    assert.equal(balance.availableBalance, '26000.00');
  });

  await t.test('05 sin aprobación adicional: bajo el umbral el retiro se entrega directo, sin solicitud ni reserva', async () => {
    const before = await counts();
    const exact = await withdraw(big.id, wbody(big.clientId, '4900.00', [['2000.00', 2], ['500.00', 1], ['100.00', 4]]));
    assert.equal(exact.status, 'EXECUTED');
    assert.equal(exact.requiresApproval, false);
    assert.equal(exact.holdId, null);
    const after = await counts();
    assert.equal(after.reserves, before.reserves);
    assert.equal(after.executed - before.executed, 1);
    // Por encima del umbral no hay atajo: la entrega directa se rechaza.
    await rejects(withdraw(big.id, wbody(big.clientId, '5000.00', [['2000.00', 2], ['1000.00', 1]])),
      'ACCOUNT_WITHDRAWAL_APPROVAL_REQUIRED', 409);
  });

  await t.test('06 sujeto a aprobación: otra persona aprueba y el cajero entrega consumiendo la reserva una vez', async () => {
    const before = await counts();
    const approved = await approve(pending);
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.decidedBy, approver);
    const asTeller = await call(f, () => withdrawals.withdrawalDetail(req(f, teller, {}, { withdrawalId: approved.id }))) as any;
    assert.equal(asTeller.capabilities.canExecute, true);
    assert.equal(approved.capabilities.approverExecutionBlocked, true, 'quien aprobó no ve la entrega');
    const done = await execute(approved, [['2000.00', 3]]);
    assert.equal(done.replayed, false);
    assert.equal(done.status, 'EXECUTED');
    assert.match(done.cashOperationCode, /^EG-\d{6}$/);
    const hold = (await sql(f, `SELECT status, consumed_movement_id FROM customer_account_holds WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, pending.holdId])).rows[0];
    assert.equal(hold.status, 'CONSUMED');
    assert.equal(hold.consumed_movement_id, done.accountMovementId);
    const balance = await balances(big.id);
    assert.equal(balance.heldBalance, '0.00');
    assert.equal(balance.ledgerBalance, '21100.00');
    const after = await counts();
    assert.equal(after.executed - before.executed, 1);
    assert.equal(after.vouchers - before.vouchers, 1);
    const voucher = await call(f, () => withdrawals.withdrawalVoucher(req(f, f.ownerId, {}, { withdrawalId: done.id }))) as any;
    assert.equal(voucher.snapshot.approval.required, true);
    assert.equal(voucher.snapshot.approval.reference, done.id);
    assert.ok(voucher.snapshot.approval.approvedBy);
  });

  await t.test('07 autoaprobación prohibida (también OWNER) y quien aprueba no entrega', async () => {
    const mine = await withdraw(big.id, wbody(big.clientId, '5000.00'), f.ownerId);
    await rejects(approve(mine, f.ownerId), 'ACCOUNT_WITHDRAWAL_SELF_APPROVAL', 403);
    await rejects(reject(mine, 'No procede', f.ownerId), 'ACCOUNT_WITHDRAWAL_SELF_APPROVAL', 403);
    // La base también lo impide aunque se salte el servicio.
    await assert.rejects(sql(f, `UPDATE customer_account_withdrawals SET status='APPROVED', decided_by=requested_by,
      decided_at=now(), version=version+1 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, mine.id]));
    const approved = await approve(mine, approver);
    await rejects(execute(approved, [['2000.00', 2], ['1000.00', 1]], approver), 'ACCOUNT_WITHDRAWAL_APPROVER_CANNOT_EXECUTE', 403);
    await assert.rejects(sql(f, `UPDATE customer_account_withdrawals SET executed_by=decided_by, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, mine.id]));
    const cancelled = await cancel(approved, 'El cliente desistió');
    assert.equal(cancelled.status, 'CANCELLED');
    const hold = (await sql(f, `SELECT status, close_reason FROM customer_account_holds WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, mine.holdId])).rows[0];
    assert.equal(hold.status, 'RELEASED');
    assert.match(hold.close_reason, /cancelado/);
  });

  await t.test('08 aprobación vencida: no se aprueba ni entrega; la reserva vence con evidencia', async () => {
    const stale = await withdraw(big.id, wbody(big.clientId, '5500.00'));
    await ageRequest(f, stale.id);
    const view = await call(f, () => withdrawals.withdrawalDetail(req(f, f.ownerId, {}, { withdrawalId: stale.id }))) as any;
    assert.equal(view.effectiveStatus, 'EXPIRED');
    assert.equal((await balances(big.id)).heldBalance, '0.00', 'una reserva vencida ya no reduce el disponible');
    await rejects(approve(stale), 'ACCOUNT_WITHDRAWAL_EXPIRED', 409);
    const row = (await sql(f, `SELECT w.status, h.status AS hold FROM customer_account_withdrawals w
      JOIN customer_account_holds h ON h.tenant_id=w.tenant_id AND h.id=w.hold_id WHERE w.tenant_id=$1 AND w.id=$2`,
    [f.tenantId, stale.id])).rows[0];
    assert.deepEqual([row.status, row.hold], ['EXPIRED', 'EXPIRED']);
    const events = (await sql(f, `SELECT event_type FROM customer_account_hold_events WHERE tenant_id=$1 AND hold_id=$2 ORDER BY created_at`,
      [f.tenantId, stale.holdId])).rows.map((r: any) => r.event_type);
    assert.deepEqual(events, ['PLACED', 'EXPIRED']);
    // Aprobada y luego vencida: tampoco se entrega.
    const late = await approve(await withdraw(big.id, wbody(big.clientId, '5100.00')));
    await ageRequest(f, late.id);
    await rejects(execute(late, [['2000.00', 2], ['1000.00', 1], ['100.00', 1]]), 'ACCOUNT_WITHDRAWAL_EXPIRED', 409);
  });

  await t.test('09 aprobación reutilizada y 10 reserva consumida dos veces: una sola entrega', async () => {
    const once = await approve(await withdraw(big.id, wbody(big.clientId, '5000.00')));
    const key = randomUUID();
    const delivered = lines(f, [['2000.00', 2], ['1000.00', 1]]);
    const run = (idempotencyKey: string) => call(f, () => withdrawals.executeWithdrawal(req(f, teller,
      { version: once.version, idempotencyKey, deliveredLines: delivered }, { withdrawalId: once.id }))) as Promise<any>;
    const races = await Promise.allSettled([run(key), run(randomUUID()), run(randomUUID())]);
    const ok = races.filter(r => r.status === 'fulfilled');
    assert.equal(ok.length, 1, 'una sola entrega por aprobación');
    const before = await counts();
    // Repetir con la clave ganadora (si fue ella) devuelve la misma entrega; otra clave ya no entrega nada.
    const winner = (ok[0] as PromiseFulfilledResult<any>).value;
    await rejects(run(randomUUID()), 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID', 409);
    await rejects(approve({ id: once.id, version: winner.version }), 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID', 409);
    assert.deepEqual(await counts(), before);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND consumed_hold_id=$2`,
      [f.tenantId, once.holdId])).rows[0].n, 1);
    // La reserva consumida no vuelve a estar activa.
    await rejects(sql(f, `UPDATE customer_account_holds SET status='ACTIVE', closed_at=NULL, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, once.holdId]), 'ACCOUNT_HOLD_TRANSITION_INVALID');
  });

  await t.test('rechazo: libera la reserva con motivo y deja la solicitud terminal', async () => {
    const asked = await withdraw(big.id, wbody(big.clientId, '5200.00'));
    const rejected = await reject(asked, 'Firma no coincide');
    assert.equal(rejected.status, 'REJECTED');
    assert.equal(rejected.decisionReason, 'Firma no coincide');
    const hold = (await sql(f, `SELECT status, closed_by FROM customer_account_holds WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, asked.holdId])).rows[0];
    assert.deepEqual([hold.status, hold.closed_by], ['RELEASED', approver]);
    await rejects(approve(rejected), 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID', 409);
    await rejects(sql(f, `UPDATE customer_account_withdrawals SET description='x', version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, asked.id]), 'ACCOUNT_WITHDRAWAL_IMMUTABLE');
  });

  await t.test('11 retención administrativa: protege los fondos retenidos', async () => {
    const held = await activeAccount();
    await fund(held, '1000.00', [['1000.00', 1]]);
    await call(f, () => ledger.placeHold(req(f, manager, { amount: '800.00', reason: 'Orden judicial', idempotencyKey: randomUUID() },
      { accountId: held.id })));
    await rejects(withdraw(held.id, wbody(held.clientId, '500.00', [['500.00', 1]])), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    const ok = await withdraw(held.id, wbody(held.clientId, '200.00', [['100.00', 2]]));
    assert.equal(ok.status, 'EXECUTED');
    const balance = await balances(held.id);
    assert.deepEqual([balance.ledgerBalance, balance.heldBalance, balance.availableBalance], ['800.00', '800.00', '0.00']);
  });

  await t.test('12 cuenta suspendida, 13 cerrada y restringida no admiten retiros', async () => {
    const suspended = await activeAccount();
    await fund(suspended, '100.00', [['100.00', 1]]);
    const view = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: suspended.id }))) as any;
    await call(f, () => accounts.suspendAccount(req(f, manager, { version: view.version, reason: 'Investigación' },
      { accountId: suspended.id })));
    await rejects(withdraw(suspended.id, wbody(suspended.clientId, '100.00', [['100.00', 1]])), 'ACCOUNT_NOT_OPERABLE', 409);
    const closed = await activeAccount();
    await call(f, () => accounts.closeAccount(req(f, manager, { version: closed.version, reason: 'Cierre a pedido' },
      { accountId: closed.id })));
    await rejects(withdraw(closed.id, wbody(closed.clientId, '10.00', [['10.00', 1]])), 'ACCOUNT_NOT_OPERABLE', 409);
    const restricted = await activeAccount();
    await fund(restricted, '100.00', [['100.00', 1]]);
    const rview = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: restricted.id }))) as any;
    await call(f, () => accounts.restrictAccount(req(f, manager, { version: rview.version, restriction: 'NO_DEBITS',
      reason: 'Orden' }, { accountId: restricted.id })));
    await rejects(withdraw(restricted.id, wbody(restricted.clientId, '100.00', [['100.00', 1]])), 'ACCOUNT_RESTRICTED', 409);
    // Aprobada antes de la suspensión: la entrega vuelve a comprobar la cuenta.
    const later = await activeAccount(f, controlled.id);
    await fundBelowThreshold(later, 2);
    const approved = await approve(await withdraw(later.id, wbody(later.clientId, '5000.00')));
    const lview = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: later.id }))) as any;
    await call(f, () => accounts.suspendAccount(req(f, manager, { version: lview.version, reason: 'Investigación' },
      { accountId: later.id })));
    const before = await counts();
    await rejects(execute(approved, [['2000.00', 2], ['1000.00', 1]]), 'ACCOUNT_NOT_OPERABLE', 409);
    assert.deepEqual(await counts(), before);
  });

  await t.test('14 jornada cerrada, 15 caja inhabilitada y 17 caja de otro cajero', async () => {
    const sessionId = await openSession(f, teller);
    await sql(f, `UPDATE cash_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP WHERE tenant_id=$1 AND id=$2`, [f.tenantId, sessionId]);
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]], { cashSessionId: sessionId })),
      'CASH_SESSION_NOT_OPERABLE', 409);
    const reopened = await openSession(f, teller);
    await sql(f, `UPDATE cash_registers SET status='INACTIVE' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, f.registerId]);
    try {
      await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]], { cashSessionId: reopened })),
        'CASH_REGISTER_NOT_OPERABLE', 409);
    } finally {
      await sql(f, `UPDATE cash_registers SET status='ACTIVE' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, f.registerId]);
    }
    // Nadie entrega desde la caja de otro, tampoco el propietario.
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]], { cashSessionId: reopened }), f.ownerId),
      'CASH_WITHDRAWAL_NOT_RESPONSIBLE', 403);
    const nobody = await member(f, 'sin-caja');
    await declare(f, nobody);
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]]), nobody), 'CASH_WITHDRAWAL_SESSION_REQUIRED', 409);
  });

  await t.test('16 denominaciones insuficientes o que no suman: no sale efectivo', async () => {
    const before = await counts();
    await rejects(withdraw(main.id, wbody(main.clientId, '50.00', [['25.00', 2]])), 'CASH_DENOMINATION_INSUFFICIENT_INVENTORY', 422);
    await rejects(withdraw(main.id, wbody(main.clientId, '150.00', [['100.00', 1]])), 'CASH_DENOMINATION_SUM_MISMATCH', 422);
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [])), 'CASH_DENOMINATION_REQUIRED', 422);
    await rejects(withdraw(main.id, { ...wbody(main.clientId, '100.00', [['100.00', 1]]), holderClientId: await customer(f) }),
      'ACCOUNT_WITHDRAWAL_NOT_HOLDER', 422);
    assert.deepEqual(await counts(), before);
  });

  await t.test('18 vencimiento: se permite devolver fondos existentes sin admitir depósitos nuevos', async () => {
    const exitAccount=await activeAccount(f,direct.id);
    await fund(exitAccount,'1000.00',[['1000.00',1]]);
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(f,text,values),f.tenantId);
    clearSimulation(f.tenantId);
    try {
      const result=await withdraw(exitAccount.id,wbody(exitAccount.clientId,'100.00',[['100.00',1]]));
      assert.equal((result as any).status,'EXECUTED');
      assert.equal((await balances(exitAccount.id)).ledgerBalance,'900.00');
      await rejects(fund(exitAccount,'100.00',[['100.00',1]]),'ACCOUNTS_MODULE_UNAVAILABLE',403);
    } finally { await restoreSubscription(); await simulate(f); }
  });

  await t.test('límites del producto: máximo por operación y diario', async () => {
    const capped = await activeAccount(f, limited.id);
    await fund(capped, '3000.00', [['1000.00', 3]]);
    await rejects(withdraw(capped.id, wbody(capped.clientId, '900.00', [['500.00', 1], ['100.00', 4]])),
      'ACCOUNT_WITHDRAWAL_LIMIT_EXCEEDED', 422);
    await withdraw(capped.id, wbody(capped.clientId, '700.00', [['500.00', 1], ['100.00', 2]]));
    await rejects(withdraw(capped.id, wbody(capped.clientId, '400.00', [['100.00', 4]])), 'ACCOUNT_WITHDRAWAL_DAILY_LIMIT_EXCEEDED', 422);
    const context = await call(f, () => withdrawals.withdrawalContext(req(f, teller, {}, { accountId: capped.id }))) as any;
    assert.equal(context.policy.withdrawnToday, '700.00');
    assert.equal(context.policy.remainingToday, '300.00');
  });

  await t.test('22 fallo contable: sin pasivo configurado o con asiento fallido, ROLLBACK completo', async () => {
    const before = await counts();
    const roles = (await sql(f, `UPDATE accounting_account_roles SET status='INACTIVE', disabled_by=$2, disabled_at=now()
      WHERE tenant_id=$1 AND role_code='CUSTOMER_DEPOSITS_LIABILITY' AND status='ACTIVE' RETURNING id`, [f.tenantId, f.ownerId])).rows;
    try {
      await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]])), 'ACCOUNT_WITHDRAWAL_ACCOUNTING_NOT_CONFIGURED', 409);
      assert.deepEqual(await counts(), before);
    } finally {
      for (const role of roles) {
        await sql(f, `INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
          SELECT tenant_id,branch_id,role_code,currency,account_id,'Restaurado por la prueba',$3 FROM accounting_account_roles
           WHERE tenant_id=$1 AND id=$2`, [f.tenantId, role.id, f.ownerId]);
      }
    }
    const balanceBefore = (await balances(main.id)).ledgerBalance;
    await induce('accounting_journal_lines', `NEW.amount = 150.00`, async () => {
      await rejects(withdraw(main.id, wbody(main.clientId, '150.00', [['100.00', 1], ['50.00', 1]])), 'TEST_INDUCED_FAILURE_164');
    });
    assert.deepEqual(await counts(), before);
    assert.equal((await balances(main.id)).ledgerBalance, balanceBefore);
  });

  await t.test('23 fallo del subledger, 24 fallo de Caja y 25 fallo del comprobante: ROLLBACK completo', async () => {
    const before = await counts();
    const balanceBefore = (await balances(main.id)).ledgerBalance;
    const inventory = async () => (await sql(f, `SELECT coalesce(sum(CASE WHEN direction='IN' THEN quantity ELSE -quantity END),0)::int AS n
      FROM cash_denomination_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].n;
    const notesBefore = await inventory();
    await induce('customer_account_movements', `NEW.amount = 250.00`, async () => {
      await rejects(withdraw(main.id, wbody(main.clientId, '250.00', [['100.00', 2], ['50.00', 1]])), 'TEST_INDUCED_FAILURE_164');
    });
    await induce('cash_denomination_movements', `NEW.source_type = 'CUSTOMER_ACCOUNT_WITHDRAWAL'`, async () => {
      await rejects(withdraw(main.id, wbody(main.clientId, '300.00', [['100.00', 3]])), 'TEST_INDUCED_FAILURE_164');
    });
    await induce('customer_account_withdrawal_vouchers', `true`, async () => {
      await rejects(withdraw(main.id, wbody(main.clientId, '350.00', [['100.00', 3], ['50.00', 1]])), 'TEST_INDUCED_FAILURE_164');
    });
    assert.deepEqual(await counts(), before, 'sin EG, billetes, hecho, asiento, débito, retiro ni comprobante');
    assert.equal((await balances(main.id)).ledgerBalance, balanceBefore);
    assert.equal(await inventory(), notesBefore, 'la gaveta conserva sus billetes');
  });

  await t.test('19 sin autorización regulatoria vigente no hay retiro (tampoco al entregar una aprobada)', async () => {
    const h = await fixture('revocada');
    await liabilityRole(h);
    const [hm, ha, ht] = [await member(h, 'gestor'), await member(h, 'aprobador'), await member(h, 'cajero')];
    for (const actor of [h.ownerId, hm, ha, ht]) await declare(h, actor);
    const hp = await product(h, 'AHO-H', { dualControlThreshold: '5000.00' });
    const account = await activeAccount(h, hp.id, { manager: hm, approver: ha });
    await openSession(h, ht);
    await fundBelowThreshold(account, 2, h, ht);
    const asked = await withdraw(account.id, wbody(account.clientId, '6000.00', [], {}, h), ht, h);
    const approved = await approve(asked, ha, h);
    await authorizeTenant(h, 'SUSPENDED');
    const before = await counts(h);
    await rejects(withdraw(account.id, wbody(account.clientId, '100.00', [['100.00', 1]], {}, h), ht, h), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    await rejects(execute(approved, [['2000.00', 3]], ht, {}, h), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    assert.deepEqual(await counts(h), before);
  });

  await t.test('20 conflicto de interés y 21 OWNER con conflicto: bloqueados al solicitar, aprobar y entregar', async () => {
    const related = await member(f, 'pariente');
    await declare(f, related, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: main.clientId, relationship: 'SPOUSE_PARTNER' }] });
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]]), related), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    const undeclared = await member(f, 'sin-declaracion');
    await rejects(withdraw(main.id, wbody(main.clientId, '100.00', [['100.00', 1]]), undeclared), 'CONFLICT_DECLARATION_REQUIRED', 409);
    // El propietario con relación con el titular tampoco aprueba (sin excepción OWNER).
    const family = await activeAccount(f, controlled.id);
    await fundBelowThreshold(family, 2);
    const asked = await withdraw(family.id, wbody(family.clientId, '5000.00'));
    await declare(f, f.ownerId, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: family.clientId, relationship: 'SIBLING' }] });
    try {
      await rejects(approve(asked, f.ownerId), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    } finally { await declare(f, f.ownerId); }
    await cancel(asked, 'Fin de la prueba');
  });

  await t.test('26 reintento tras timeout: misma clave recupera; otro contenido con la misma clave es conflicto', async () => {
    const payload = wbody(main.clientId, '120.00', [['100.00', 1], ['10.00', 2]]);
    const triple = await Promise.all([withdraw(main.id, payload), withdraw(main.id, payload), withdraw(main.id, payload)]);
    assert.equal(new Set(triple.map(r => r.id)).size, 1);
    const before = await counts();
    const retry = await withdraw(main.id, payload);
    assert.equal(retry.replayed, true);
    assert.equal(retry.cashOperationCode, triple[0].cashOperationCode);
    assert.deepEqual(await counts(), before);
    await rejects(withdraw(main.id, { ...payload, amount: '130.00', deliveredLines: lines(f, [['100.00', 1], ['10.00', 3]]) }),
      'IDEMPOTENCY_CONFLICT', 409);
  });

  await t.test('27 EG y 28 MOV únicos: sin duplicados entre retiros y depósitos', async () => {
    const codes = (await sql(f, `SELECT cash_sequence_code FROM customer_account_withdrawals WHERE tenant_id=$1 AND status='EXECUTED'`,
      [f.tenantId])).rows.map((r: any) => r.cash_sequence_code);
    assert.equal(new Set(codes).size, codes.length);
    assert.ok(codes.every((code: string) => /^EG-/.test(code)));
    const vouchers = (await sql(f, `SELECT voucher_number FROM customer_account_vouchers WHERE tenant_id=$1
      UNION ALL SELECT voucher_number FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1`, [f.tenantId])).rows.map((r: any) => r.voucher_number);
    assert.equal(new Set(vouchers).size, vouchers.length, 'la serie MOV es común y no se repite');
    const depositNumber = (await sql(f, 'SELECT voucher_number FROM customer_account_vouchers WHERE tenant_id=$1 LIMIT 1', [f.tenantId])).rows[0].voucher_number;
    const executed = (await sql(f, `SELECT id FROM customer_account_withdrawals WHERE tenant_id=$1 AND status='EXECUTED' LIMIT 1`, [f.tenantId])).rows[0].id;
    await rejects(sql(f, `INSERT INTO customer_account_withdrawal_vouchers(tenant_id,withdrawal_id,voucher_number,snapshot,snapshot_sha256,issued_by)
      VALUES($1,$2,$3,'{}',repeat('0',64),$4)`, [f.tenantId, executed, depositNumber, f.ownerId]), 'ACCOUNT_VOUCHER_NUMBER_DUPLICATED');
    // Un egreso de retiro sin su retiro ejecutado no llega al COMMIT.
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => {
      const session = (await client.query(`SELECT id, operational_date::text AS d FROM cash_sessions WHERE tenant_id=$1
        AND status='OPEN' AND responsible_user_id=$2 LIMIT 1`, [f.tenantId, teller])).rows[0];
      const code = await denominations.nextCashOperationCode(client, { tenantId: f.tenantId, kind: 'EGRESS', operationalDate: session.d });
      await cashRepository.createMovement(client, { tenantId: f.tenantId, branchId: f.branchId, sessionId: session.id,
        movementType: 'CUSTOMER_ACCOUNT_WITHDRAWAL', direction: 'OUTFLOW', category: 'x', amount: 5, currency: 'DOP',
        operationalDate: session.d, reason: 'sin retiro', evidenceUrls: [], actorId: teller, idempotencyKey: randomUUID(),
        sequenceCode: code, sourceType: 'customer_account_withdrawal', sourceId: randomUUID() });
    })), 'ACCOUNT_WITHDRAWAL_INCOMPLETE');
    // Una reserva de retiro sin solicitud tampoco.
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => {
      await ledger.reserveFunds(client, { tenantId: f.tenantId, accountId: main.id, amount: '10.00', currency: 'DOP', actorId: teller,
        reason: 'Reserva huérfana', sourceModule: 'accounts', sourceType: 'customer_account_withdrawal', sourceId: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(), idempotencyKey: randomUUID() });
    })), 'ACCOUNT_WITHDRAWAL_INCOMPLETE');
    await rejects(sql(f, `DELETE FROM customer_account_withdrawals WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_WITHDRAWAL_IMMUTABLE');
  });

  await t.test('29 aislamiento: otra empresa no ve, aprueba ni entrega retiros ajenos', async () => {
    const other = fixtures.find(item => item.tenantId !== f.tenantId)!;
    const anyWithdrawal = (await sql(f, 'SELECT id FROM customer_account_withdrawals WHERE tenant_id=$1 LIMIT 1', [f.tenantId])).rows[0].id;
    await rejects(call(other, () => withdrawals.withdrawalDetail(req(other, other.ownerId, {}, { withdrawalId: anyWithdrawal }))),
      'ACCOUNT_WITHDRAWAL_NOT_FOUND', 404);
    await rejects(approve({ id: anyWithdrawal, version: 1 }, other.ownerId, other), 'ACCOUNT_WITHDRAWAL_NOT_FOUND', 404);
    await rejects(call(other, () => withdrawals.createWithdrawal(req(other, other.ownerId, wbody(main.clientId, '10.00', [['10.00', 1]]),
      { accountId: main.id }))), 'ACCOUNT_NOT_FOUND', 404);
  });

  await t.test('30 conciliación: subledger igual al pasivo del mayor con depósitos y retiros', async () => {
    const result = await call(f, () => ledger.ledgerReconciliation(req(f, f.ownerId))) as any;
    assert.equal(result.status, 'RECONCILED');
    assert.equal(result.unlinkedDeposits, 0);
    assert.equal(result.unlinkedWithdrawals, 0);
    assert.equal(result.monetaryOperations, 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS');
    const dop = result.generalLedger.lines.find((line: any) => line.currency === 'DOP');
    assert.equal(dop.difference, '0.00');
    const totals = (await sql(f, `SELECT ledger::text FROM customer_account_subledger_totals_162($1) WHERE currency='DOP'`, [f.tenantId])).rows[0];
    assert.equal(dop.subledger, totals.ledger);
  });

  await t.test('31 reimpresión: el comprobante original, idéntico y auditado', async () => {
    const first = (await sql(f, `SELECT id FROM customer_account_withdrawals WHERE tenant_id=$1 AND status='EXECUTED'
      ORDER BY executed_at LIMIT 1`, [f.tenantId])).rows[0].id;
    const voucher = await call(f, () => withdrawals.withdrawalVoucher(req(f, f.ownerId, {}, { withdrawalId: first }))) as any;
    assert.equal(voucher.snapshot.documentType, 'ACCOUNT_WITHDRAWAL');
    assert.equal(voucher.snapshot.amount, '1500.00');
    assert.equal(voucher.snapshot.ledgerBalanceAfter, '18500.00', 'saldo de su momento, no el actual');
    assert.match(voucher.snapshot.cashOperationCode, /^EG-/);
    assert.match(voucher.snapshot.voucherNumber, /^MOV-/);
    assert.match(voucher.snapshot.holder.documentMasked, /^•+\d{4}$/);
    assert.ok(voucher.snapshot.accountMovementId);
    assert.deepEqual(voucher.snapshot.approval, { required: false });
    const again = await call(f, () => withdrawals.withdrawalVoucher(req(f, f.ownerId, {}, { withdrawalId: first }))) as any;
    assert.deepEqual(again.snapshot, voucher.snapshot);
    assert.equal(again.snapshotSha256, voucher.snapshotSha256);
    await rejects(sql(f, `UPDATE customer_account_withdrawal_vouchers SET snapshot='{}' WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_WITHDRAWAL_IMMUTABLE');
    await rejects(sql(f, `DELETE FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_WITHDRAWAL_IMMUTABLE');
  });

  await t.test('32 compatibilidad de depósitos: siguen operando y su serie convive con los retiros', async () => {
    const before = (await balances(main.id)).ledgerBalance;
    const result = await fund(main, '500.00', [['500.00', 1]]);
    assert.match(result.voucherNumber, /^MOV-/);
    assert.match(result.cashOperationCode, /^CJ-/);
    const after = (await balances(main.id)).ledgerBalance;
    const toCents = (value: string) => BigInt(value.replace('.', ''));
    assert.equal(toCents(after) - toCents(before), 50000n);
  });

  await t.test('33 préstamos intactos y 34 cliente con préstamo y sin cuenta', async () => {
    const borrower = await customer(f);
    const loanId = randomUUID();
    await sql(f, `INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,annual_interest_rate,installment_count,
      frequency,disbursement_date,first_payment_date,planned_first_payment_date,total_interest,total_payable,status,
      created_by,currency,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,$4,1000,0,1,'MONTHLY',CURRENT_DATE,CURRENT_DATE+30,CURRENT_DATE+30,0,1000,'ACTIVE',$5,'DOP',$6,'{}',$7,$7)`,
    [loanId, f.tenantId, borrower, `RET-${loanId.slice(0, 20)}`, f.ownerId, f.policyVersionId, f.branchId]);
    const list = await call(f, () => accounts.clientAccounts(req(f, f.ownerId, {}, { clientId: borrower }))) as any;
    assert.deepEqual(list.items, [], 'tiene préstamo y ninguna cuenta');
    const columns = (await pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema='public'
      AND column_name='account_id' AND table_name IN ('loans','payments','payment_allocations','installments','loan_disbursements')`)).rows;
    assert.deepEqual(columns, []);
    const loanTypes = (await pool.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname='cash_movements_type_valid_116'`)).rows[0].d;
    for (const value of ['LOAN_DISBURSEMENT', 'WITHDRAWAL', 'DEPOSIT', 'CUSTOMER_ACCOUNT_DEPOSIT']) assert.match(loanTypes, new RegExp(`'${value}'`));
  });

  await t.test('35 RLS y privilegios: tablas aisladas por empresa, sin lectura sin contexto', async () => {
    const client = await pool.connect();
    try {
      await client.query(`SELECT set_config('app.tenant_id', '', false)`);
      for (const table of ['customer_account_withdrawals', 'customer_account_withdrawal_vouchers']) {
        const row = (await client.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`, [table])).rows[0];
        assert.deepEqual([row.relrowsecurity, row.relforcerowsecurity], [true, true], table);
        assert.equal((await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, 'sin tenant no se ve nada');
      }
    } finally { client.release(); }
    const types = (await pool.query(`SELECT string_agg(code||':'||status, ',' ORDER BY code) AS s FROM account_movement_types
      WHERE code NOT LIKE 'TEST\\_%'`)).rows[0].s;
    // 169 habilita las transferencias internas, 170 los pagos de préstamos y 173 los intereses; las comisiones siguen reservadas.
    assert.equal(types, 'BANK_TRANSFER_IN:ENABLED,CASH_DEPOSIT:ENABLED,CASH_WITHDRAWAL:ENABLED,CHECK_DEPOSIT:ENABLED,FEE_DEBIT:ENABLED,INTEREST_CREDIT:ENABLED,LOAN_PAYMENT:ENABLED,LOAN_PRINCIPAL_PAYMENT:ENABLED,TRANSFER_IN:ENABLED,TRANSFER_OUT:ENABLED');
  });

  await t.test('contexto y bandeja: saldos del servidor, política, jornadas con billetes y solicitudes vigentes', async () => {
    const context = await call(f, () => withdrawals.withdrawalContext(req(f, teller, {}, { accountId: big.id }))) as any;
    assert.equal(context.holder.clientId, big.clientId);
    assert.equal(context.policy.approvalThreshold, '5000.00');
    assert.ok(context.sessions[0].inventory.some((line: any) => line.faceValue === '2000.00' && line.available > 0));
    assert.equal(context.accountingConfigured, true);
    assert.equal(context.authorized, true);
    const asked = await withdraw(big.id, wbody(big.clientId, '5000.00'));
    const inbox = await call(f, () => withdrawals.pendingWithdrawals(req(f, approver))) as any;
    const item = inbox.items.find((row: any) => row.id === asked.id);
    assert.equal(item.capabilities.canApprove, true);
    const own = await call(f, () => withdrawals.pendingWithdrawals(req(f, teller))) as any;
    assert.equal(own.items.find((row: any) => row.id === asked.id).capabilities.selfApprovalBlocked, true);
    await cancel(asked, 'Fin de la prueba');
  });
});
