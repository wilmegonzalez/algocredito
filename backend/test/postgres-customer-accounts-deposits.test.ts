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
 * Cuentas de Clientes fase 2B (163) sobre PostgreSQL desechable: depósito en
 * efectivo integrado con Caja (jornada, billetes, cambio, CJ), Contabilidad
 * (débito caja del cajero, crédito pasivo de depósitos), subledger CASH_DEPOSIT,
 * comprobante MOV y auditoría, en una sola transacción.
 *
 * Los fallos intermedios se inducen con disparadores solo de esta base
 * desechable (creados y retirados por la prueba) para demostrar ROLLBACK total.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts163-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-deposits');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 163: depósitos en efectivo a cuentas de clientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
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
  t.after(async () => {
    const client = await pool.connect();
    try {
      await client.query('DROP TRIGGER IF EXISTS zz_test_fail_163 ON customer_account_movements');
      await client.query('DROP TRIGGER IF EXISTS zz_test_fail_163 ON customer_account_vouchers');
      await client.query('DROP TRIGGER IF EXISTS zz_test_fail_163 ON accounting_journal_lines');
      await client.query('DROP FUNCTION IF EXISTS zz_test_fail_163()');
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
      const f = await seedCashTenant(client, { label: `DEP ${label}` });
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
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}1`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Rosa','Depositante','8095550163',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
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
  async function openSession(f: Fixture, responsible: string, fund: Array<[string, number]> = [['500.00', 4], ['100.00', 10]]) {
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

  // Empresa principal: producto, aprobador, cajero y pasivo configurado.
  const f = await fixture('principal');
  await liabilityRole(f);
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'cajero');
  for (const actor of [f.ownerId, approver, manager, teller]) await declare(f, actor);
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-DEP', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro con depósitos', changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as any;
  async function activeAccount(target = f, prod = product.id, actors = { manager, approver }) {
    const clientId = await customer(target);
    const requested = (await call(target, () => accounts.requestAccount(req(target, actors.manager,
      { productId: prod, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(target, () => accounts.approveAccount(req(target, actors.approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id as string, clientId, number: active.accountNumber as string, version: active.version as number };
  }
  const body = (clientId: string, amount: string, received: Array<[string, number]>, change: Array<[string, number]> = [],
    extra: Record<string, unknown> = {}) => ({
    depositorClientId: clientId, amount, idempotencyKey: randomUUID(),
    receivedLines: received.map(([face, quantity]) => note(f, face, quantity)),
    changeLines: change.map(([face, quantity]) => note(f, face, quantity)), ...extra
  });
  const deposit = (account: string, payload: Record<string, unknown>, actor = teller, target = f) =>
    call(target, () => deposits.createDeposit(req(target, actor, payload, { accountId: account }))) as Promise<any>;
  const counts = async (target = f) => (await sql(target, `SELECT
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1 AND movement_type='CUSTOMER_ACCOUNT_DEPOSIT') AS cash,
      (SELECT count(*)::int FROM cash_denomination_movements WHERE tenant_id=$1 AND source_type IN ('CUSTOMER_ACCOUNT_DEPOSIT','CUSTOMER_DEPOSIT_CHANGE')) AS notes,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_DEPOSIT') AS events,
      (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_DEPOSIT') AS entries,
      (SELECT count(*)::int FROM customer_account_movements WHERE tenant_id=$1 AND movement_type='CASH_DEPOSIT') AS credits,
      (SELECT count(*)::int FROM customer_account_deposits WHERE tenant_id=$1) AS deposits,
      (SELECT count(*)::int FROM customer_account_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module IN ('CASH_INCOME','ACCOUNT_VOUCHER')) AS numbers,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_DEPOSIT_RECORDED') AS audits`, [target.tenantId])).rows[0];
  const balance = async (accountId: string, target = f) =>
    (await call(target, () => ledger.accountBalance(req(target, f.ownerId, {}, { accountId }))) as any).ledgerBalance as string;

  await openSession(f, teller);
  const main = await activeAccount();

  await t.test('01 depósito exitoso: caja, CJ, billetes, asiento, crédito, comprobante y auditoría juntos', async () => {
    const before = await counts();
    const result = await deposit(main.id, body(main.clientId, '1500.00', [['1000.00', 2]], [['500.00', 1]]));
    assert.equal(result.replayed, false);
    assert.equal(result.amount, '1500.00');
    assert.equal(result.receivedAmount, '2000.00');
    assert.equal(result.changeAmount, '500.00');
    assert.match(result.cashOperationCode, /^CJ-\d{6}$/);
    assert.match(result.voucherNumber, /^MOV-\d{4}-000001$/);
    assert.equal(await balance(main.id), '1500.00');
    const after = await counts();
    for (const key of ['cash', 'events', 'entries', 'credits', 'deposits', 'vouchers', 'audits']) {
      assert.equal(after[key] - before[key], 1, key);
    }
    assert.equal(after.notes - before.notes, 2);
    assert.equal(after.numbers - before.numbers, 2, 'un CJ y un MOV');
    const lines = (await sql(f, `SELECT l.direction, l.amount::text, c.account_type,
        CASE WHEN EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id
               AND r.status='ACTIVE' AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY') THEN 'CUSTOMER_DEPOSITS_LIABILITY'
             WHEN EXISTS (SELECT 1 FROM accounting_account_roles r WHERE r.tenant_id=l.tenant_id AND r.account_id=l.account_id
               AND r.status='ACTIVE' AND r.role_code='CASHIER_CASH_CONTROL') THEN 'CASHIER_CASH_CONTROL' END AS role_code
        FROM accounting_journal_lines l JOIN accounting_chart_of_accounts c ON c.tenant_id=l.tenant_id AND c.id=l.account_id
       WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.direction DESC`, [f.tenantId, result.journalEntryId])).rows;
    assert.deepEqual(lines.map((l: any) => [l.direction, l.amount, l.role_code, l.account_type]), [
      ['DEBIT', '1500.00', 'CASHIER_CASH_CONTROL', 'ASSET'], ['CREDIT', '1500.00', 'CUSTOMER_DEPOSITS_LIABILITY', 'LIABILITY']]);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM accounting_journal_lines l JOIN accounting_chart_of_accounts c
        ON c.tenant_id=l.tenant_id AND c.id=l.account_id WHERE l.tenant_id=$1 AND l.entry_id=$2 AND c.account_type='INCOME'`,
    [f.tenantId, result.journalEntryId])).rows[0].n, 0, 'nunca ingreso');
    const inventory = (await sql(f, `SELECT source_type, direction, quantity FROM cash_denomination_movements
       WHERE tenant_id=$1 AND source_id=$2 ORDER BY source_type`, [f.tenantId, result.id])).rows;
    assert.deepEqual(inventory.map((r: any) => [r.source_type, r.direction, r.quantity]),
      [['CUSTOMER_ACCOUNT_DEPOSIT', 'IN', 2], ['CUSTOMER_DEPOSIT_CHANGE', 'OUT', 1]]);
    const audit = (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_DEPOSIT_RECORDED'
       AND metadata->>'depositId'=$2`, [f.tenantId, result.id])).rows[0].metadata;
    assert.equal(audit.voucherNumber, result.voucherNumber);
    assert.equal(audit.cashOperationCode, result.cashOperationCode);
  });

  await t.test('02 duplicado: misma clave y contenido devuelve el mismo depósito sin efectos nuevos', async () => {
    const payload = body(main.clientId, '100.00', [['100.00', 1]]);
    const first = await deposit(main.id, payload);
    const before = await counts();
    const again = await deposit(main.id, payload);
    assert.equal(again.replayed, true);
    assert.equal(again.id, first.id);
    assert.equal(again.cashOperationCode, first.cashOperationCode);
    assert.deepEqual(await counts(), before);
  });

  await t.test('03 concurrencia: doble clic con la misma clave produce un solo depósito; claves distintas, dos', async () => {
    const before = await counts();
    const payload = body(main.clientId, '200.00', [['200.00', 1]]);
    const results = await Promise.allSettled([deposit(main.id, payload), deposit(main.id, payload), deposit(main.id, payload)]);
    const ok = results.filter(r => r.status === 'fulfilled').map(r => (r as PromiseFulfilledResult<any>).value);
    assert.equal(ok.length, 3);
    assert.equal(new Set(ok.map(r => r.id)).size, 1);
    assert.equal((await counts()).deposits - before.deposits, 1);
    const pair = await Promise.all([deposit(main.id, body(main.clientId, '50.00', [['50.00', 1]])),
      deposit(main.id, body(main.clientId, '50.00', [['50.00', 1]]))]);
    assert.notEqual(pair[0].id, pair[1].id);
    assert.notEqual(pair[0].cashOperationCode, pair[1].cashOperationCode);
    const sequences = (await sql(f, `SELECT sequence FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2
       ORDER BY sequence`, [f.tenantId, main.id])).rows.map((r: any) => Number(r.sequence));
    assert.deepEqual(sequences, sequences.map((_, i) => i + 1), 'secuencia del subledger sin huecos');
  });

  await t.test('04 fallo de Caja (sin jornada abierta): nada se registra', async () => {
    const other = await member(f, 'sin-caja');
    await declare(f, other);
    const before = await counts();
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]]), other), 'CASH_DEPOSIT_SESSION_REQUIRED', 409);
    assert.deepEqual(await counts(), before);
  });

  await t.test('05 fallo contable (pasivo sin configurar): ROLLBACK de Caja y CJ', async () => {
    const g = await fixture('sin-pasivo');
    const [gm, ga, gt] = [await member(g, 'gestor'), await member(g, 'aprobador'), await member(g, 'cajero')];
    for (const actor of [g.ownerId, gm, ga, gt]) await declare(g, actor);
    const gp = await call(g, () => accounts.createProduct(req(g, g.ownerId, { code: 'AHO-G', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro G', changeReason: 'Producto', requiresIdentityDocument: false } }))) as any;
    const account = await activeAccount(g, gp.id, { manager: gm, approver: ga });
    await openSession(g, gt);
    const before = await counts(g);
    await rejects(call(g, () => deposits.createDeposit(req(g, gt, { ...body(account.clientId, '10.00', [['10.00', 1]]) },
      { accountId: account.id }))), 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_CONFIGURED', 409);
    assert.deepEqual(await counts(g), before, 'sin movimiento, billetes, CJ, hecho ni crédito');
  });

  async function induce(table: string, condition: string, run: () => Promise<void>) {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_163() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_163'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_163 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_163()`);
    try { await run(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_163 ON ${table}`); }
  }

  await t.test('06 fallo del subledger: ROLLBACK de Caja, CJ, hecho y asiento', async () => {
    const before = await counts();
    await induce('customer_account_movements', `NEW.amount = 77.00`, async () => {
      await rejects(deposit(main.id, body(main.clientId, '77.00', [['50.00', 1], ['25.00', 1], ['1.00', 2]])), 'TEST_INDUCED_FAILURE_163');
    });
    assert.deepEqual(await counts(), before);
  });

  await t.test('07 fallo contable inducido en el asiento: ROLLBACK completo', async () => {
    const before = await counts();
    await induce('accounting_journal_lines', `NEW.amount = 78.00`, async () => {
      await rejects(deposit(main.id, body(main.clientId, '78.00', [['50.00', 1], ['25.00', 1], ['1.00', 3]])), 'TEST_INDUCED_FAILURE_163');
    });
    assert.deepEqual(await counts(), before);
  });

  await t.test('08 fallo del comprobante: ROLLBACK de todo, incluido el crédito', async () => {
    const before = await counts();
    const balanceBefore = await balance(main.id);
    await induce('customer_account_vouchers', `true`, async () => {
      await rejects(deposit(main.id, body(main.clientId, '79.00', [['50.00', 1], ['25.00', 1], ['1.00', 4]])), 'TEST_INDUCED_FAILURE_163');
    });
    assert.deepEqual(await counts(), before);
    assert.equal(await balance(main.id), balanceBefore);
  });

  await t.test('09 cuenta suspendida y cerrada no reciben depósitos', async () => {
    const suspended = await activeAccount();
    await call(f, () => accounts.suspendAccount(req(f, manager, { version: suspended.version, reason: 'Investigación' },
      { accountId: suspended.id })));
    await rejects(deposit(suspended.id, body(suspended.clientId, '10.00', [['10.00', 1]])), 'ACCOUNT_NOT_OPERABLE', 409);
    const closed = await activeAccount();
    await call(f, () => accounts.closeAccount(req(f, manager, { version: closed.version, reason: 'Cierre a pedido' },
      { accountId: closed.id })));
    await rejects(deposit(closed.id, body(closed.clientId, '10.00', [['10.00', 1]])), 'ACCOUNT_NOT_OPERABLE', 409);
    const restricted = await activeAccount();
    await call(f, () => accounts.restrictAccount(req(f, manager, { version: restricted.version, restriction: 'NO_CREDITS',
      reason: 'Orden' }, { accountId: restricted.id })));
    await rejects(deposit(restricted.id, body(restricted.clientId, '10.00', [['10.00', 1]])), 'ACCOUNT_RESTRICTED', 409);
  });

  await t.test('10 sin autorización regulatoria vigente no hay depósito', async () => {
    const h = await fixture('revocada');
    await liabilityRole(h);
    const [hm, ha, ht] = [await member(h, 'gestor'), await member(h, 'aprobador'), await member(h, 'cajero')];
    for (const actor of [h.ownerId, hm, ha, ht]) await declare(h, actor);
    const hp = await call(h, () => accounts.createProduct(req(h, h.ownerId, { code: 'AHO-H', productType: 'SAVINGS_DEMAND',
      version: { name: 'Ahorro H', changeReason: 'Producto', requiresIdentityDocument: false } }))) as any;
    const account = await activeAccount(h, hp.id, { manager: hm, approver: ha });
    await openSession(h, ht);
    await authorizeTenant(h, 'SUSPENDED');
    const before = await counts(h);
    await rejects(call(h, () => deposits.createDeposit(req(h, ht, body(account.clientId, '10.00', [['10.00', 1]]),
      { accountId: account.id }))), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
    assert.deepEqual(await counts(h), before);
  });

  await t.test('11 sin licencia comercial no hay depósito (la simulación no se falsifica fuera de pruebas)', async () => {
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(f,text,values),f.tenantId);
    clearSimulation(f.tenantId);
    try {
      await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]])), 'ACCOUNTS_MODULE_UNAVAILABLE', 403);
    } finally { await restoreSubscription(); await simulate(f); }
  });

  await t.test('12 jornada cerrada y 13 caja inhabilitada rechazan el depósito', async () => {
    const sessionId = await openSession(f, teller);
    await sql(f, `UPDATE cash_sessions SET status='CLOSED', closed_at=CURRENT_TIMESTAMP WHERE tenant_id=$1 AND id=$2`, [f.tenantId, sessionId]);
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]], [], { cashSessionId: sessionId })),
      'CASH_SESSION_NOT_OPERABLE', 409);
    const reopened = await openSession(f, teller);
    await sql(f, `UPDATE cash_registers SET status='INACTIVE' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, f.registerId]);
    try {
      await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]], [], { cashSessionId: reopened })),
        'CASH_REGISTER_NOT_OPERABLE', 409);
    } finally {
      await sql(f, `UPDATE cash_registers SET status='ACTIVE' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, f.registerId]);
    }
    // Nadie recibe en la caja de otro, tampoco el propietario.
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]], [], { cashSessionId: reopened }), f.ownerId),
      'CASH_DEPOSIT_NOT_RESPONSIBLE', 403);
  });

  await t.test('14 conflicto de interés y declaración ausente bloquean, sin excepción OWNER', async () => {
    const related = await member(f, 'pariente');
    const sessionHolder = related;
    await declare(f, related, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: main.clientId, relationship: 'SPOUSE_PARTNER' }] });
    const sessionId = await openSession(f, sessionHolder);
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]], [], { cashSessionId: sessionId }), related),
      'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    const undeclared = await member(f, 'sin-declaracion');
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]]), undeclared), 'CONFLICT_DECLARATION_REQUIRED', 409);
    await openSession(f, teller);
  });

  await t.test('15 rol de caja ausente: mapeo faltante revierte todo', async () => {
    const before = await counts();
    await sql(f, `UPDATE accounting_account_roles SET status='INACTIVE', disabled_by=$2, disabled_at=now()
      WHERE tenant_id=$1 AND role_code='CASHIER_CASH_CONTROL' AND status='ACTIVE' RETURNING id`, [f.tenantId, f.ownerId]);
    const disabled = (await sql(f, `SELECT id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='CASHIER_CASH_CONTROL'
      ORDER BY created_at DESC LIMIT 1`, [f.tenantId])).rows[0].id;
    try {
      await rejects(deposit(main.id, body(main.clientId, '10.00', [['10.00', 1]])), 'ACCOUNT_DEPOSIT_ACCOUNTING_NOT_CONFIGURED', 409);
      assert.deepEqual(await counts(), before);
    } finally {
      await sql(f, `INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT tenant_id,branch_id,role_code,currency,account_id,'Restaurado por la prueba',$3 FROM accounting_account_roles
         WHERE tenant_id=$1 AND id=$2`, [f.tenantId, disabled, f.ownerId]);
    }
  });

  await t.test('16 moneda y 17 denominaciones incorrectas', async () => {
    const usd = (await sql(f, `SELECT id FROM currency_denominations WHERE currency='USD' LIMIT 1`)).rows[0]?.id;
    if (usd) {
      await rejects(deposit(main.id, { ...body(main.clientId, '10.00', [['10.00', 1]]), receivedLines: [{ denominationId: usd, quantity: 10 }] }),
        'CASH_DENOMINATION_INVALID', 422);
    }
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['25.00', 1]])), 'CASH_DENOMINATION_SUM_MISMATCH', 422);
    await rejects(deposit(main.id, body(main.clientId, '10.00', [['2000.00', 1]], [['1000.00', 1], ['500.00', 1], ['200.00', 2], ['50.00', 1], ['25.00', 1], ['10.00', 1], ['5.00', 1]])),
      'CASH_DENOMINATION_INSUFFICIENT_INVENTORY', 422);
    await rejects(deposit(main.id, { ...body(main.clientId, '10.00', [['10.00', 1]]), depositorClientId: await customer(f) }),
      'ACCOUNT_DEPOSIT_DEPOSITOR_NOT_HOLDER', 422);
  });

  await t.test('18 reintento tras timeout: misma clave recupera; otro contenido con la misma clave es conflicto', async () => {
    const payload = body(main.clientId, '30.00', [['25.00', 1], ['5.00', 1]]);
    const first = await deposit(main.id, payload);
    const retry = await deposit(main.id, payload);
    assert.equal(retry.id, first.id);
    await rejects(deposit(main.id, { ...payload, amount: '40.00', receivedLines: [note(f, '25.00', 1), note(f, '10.00', 1), note(f, '5.00', 1)] }), 'IDEMPOTENCY_CONFLICT', 409);
  });

  await t.test('19 CJ y 20 asiento únicos por depósito', async () => {
    const rows = (await sql(f, `SELECT d.cash_sequence_code, d.journal_entry_id, d.accounting_event_id FROM customer_account_deposits d
       WHERE d.tenant_id=$1`, [f.tenantId])).rows;
    assert.equal(new Set(rows.map((r: any) => r.cash_sequence_code)).size, rows.length);
    assert.equal(new Set(rows.map((r: any) => r.journal_entry_id)).size, rows.length);
    const perEvent = (await sql(f, `SELECT count(*)::int AS n FROM accounting_journal_entries e JOIN customer_account_deposits d
        ON d.tenant_id=e.tenant_id AND d.accounting_event_id=e.event_id WHERE e.tenant_id=$1`, [f.tenantId])).rows[0].n;
    assert.equal(perEvent, rows.length);
    // Un movimiento de caja de depósito sin su depósito no llega al COMMIT.
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => {
      const session = (await client.query(`SELECT id, operational_date::text AS d FROM cash_sessions WHERE tenant_id=$1
        AND status='OPEN' AND responsible_user_id=$2 LIMIT 1`, [f.tenantId, teller])).rows[0];
      const code = await denominations.nextCashOperationCode(client, { tenantId: f.tenantId, kind: 'INCOME', operationalDate: session.d });
      await cashRepository.createMovement(client, { tenantId: f.tenantId, branchId: f.branchId, sessionId: session.id,
        movementType: 'CUSTOMER_ACCOUNT_DEPOSIT', direction: 'INFLOW', category: 'x', amount: 5, currency: 'DOP',
        operationalDate: session.d, reason: 'sin depósito', evidenceUrls: [], actorId: teller, idempotencyKey: randomUUID(),
        sequenceCode: code, sourceType: 'customer_account_deposit', sourceId: randomUUID() });
    })), 'ACCOUNT_DEPOSIT_INCOMPLETE');
    // Un depósito confirmado es inmutable, también para el dueño de los objetos.
    await rejects(sql(f, `UPDATE customer_account_deposits SET description='x' WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_DEPOSIT_IMMUTABLE');
    await rejects(sql(f, `DELETE FROM customer_account_deposits WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_DEPOSIT_IMMUTABLE');
  });

  await t.test('21 aislamiento: otra empresa no ve ni deposita en la cuenta', async () => {
    const other = fixtures.find(item => item !== f)!;
    const anyDeposit = (await sql(f, 'SELECT id FROM customer_account_deposits WHERE tenant_id=$1 LIMIT 1', [f.tenantId])).rows[0].id;
    await rejects(call(other, () => deposits.depositDetail(req(other, other.ownerId, {}, { depositId: anyDeposit }))), 'ACCOUNT_DEPOSIT_NOT_FOUND', 404);
    await rejects(call(other, () => deposits.createDeposit(req(other, other.ownerId, body(main.clientId, '10.00', [['10.00', 1]]),
      { accountId: main.id }))), 'ACCOUNT_NOT_FOUND', 404);
  });

  await t.test('22 sin permiso: la base rechaza escrituras directas del depósito sin sus piezas', async () => {
    await assert.rejects(sql(f, `INSERT INTO customer_account_deposits(id,tenant_id,account_id,client_id,branch_id,currency,amount,
        received_amount,change_amount,operational_date,cash_session_id,cash_register_id,custodian_user_id,cash_movement_id,
        cash_sequence_code,accounting_event_id,journal_entry_id,account_movement_id,idempotency_key,request_fingerprint,created_by)
      SELECT gen_random_uuid(),tenant_id,account_id,client_id,branch_id,currency,amount,received_amount,change_amount,operational_date,
        cash_session_id,cash_register_id,custodian_user_id,cash_movement_id,cash_sequence_code,accounting_event_id,journal_entry_id,
        account_movement_id,gen_random_uuid(),repeat('0',64),created_by FROM customer_account_deposits WHERE tenant_id=$1 LIMIT 1`,
    [f.tenantId]));
  });

  await t.test('23 conciliación: subledger igual al pasivo del mayor, sin depósitos incompletos', async () => {
    const result = await call(f, () => ledger.ledgerReconciliation(req(f, f.ownerId))) as any;
    assert.equal(result.status, 'RECONCILED');
    assert.equal(result.unlinkedDeposits, 0);
    const dop = result.generalLedger.lines.find((line: any) => line.currency === 'DOP');
    assert.equal(dop.subledger, await balance(main.id));
    assert.equal(dop.difference, '0.00');
    const g = fixtures.find(item => item.tenantId !== f.tenantId)!;
    const none = await call(g, () => ledger.ledgerReconciliation(req(g, g.ownerId))) as any;
    assert.equal(none.generalLedger.status, 'NOT_CONFIGURED');
  });

  await t.test('24 reimpresión: el comprobante original, idéntico y auditado', async () => {
    const first = (await sql(f, 'SELECT id FROM customer_account_deposits WHERE tenant_id=$1 ORDER BY created_at LIMIT 1', [f.tenantId])).rows[0].id;
    const voucher = await call(f, () => deposits.depositVoucher(req(f, f.ownerId, {}, { depositId: first }))) as any;
    assert.equal(voucher.snapshot.amount, '1500.00');
    assert.equal(voucher.snapshot.ledgerBalanceAfter, '1500.00', 'saldo de su momento, no el actual');
    assert.match(voucher.snapshot.depositor.documentMasked, /^•+\d{4}$/);
    const again = await call(f, () => deposits.depositVoucher(req(f, f.ownerId, {}, { depositId: first }))) as any;
    assert.deepEqual(again.snapshot, voucher.snapshot);
    assert.equal(again.snapshotSha256, voucher.snapshotSha256);
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_VOUCHER_REPRINTED'`,
      [f.tenantId])).rows[0].n >= 2, true);
    await rejects(sql(f, `DELETE FROM customer_account_vouchers WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_DEPOSIT_IMMUTABLE');
    await rejects(sql(f, `UPDATE customer_account_vouchers SET snapshot='{}' WHERE tenant_id=$1`, [f.tenantId]), 'ACCOUNT_DEPOSIT_IMMUTABLE');
  });

  await t.test('contexto del depósito: titular fijo, jornadas propias, denominaciones y configuración contable', async () => {
    const context = await call(f, () => deposits.depositContext(req(f, teller, {}, { accountId: main.id }))) as any;
    assert.equal(context.depositor.clientId, main.clientId);
    assert.equal(context.depositor.relationship, 'PRIMARY_HOLDER');
    assert.ok(context.sessions.length >= 1);
    assert.ok(context.denominations.some((d: any) => d.faceValue === '2000.00'));
    assert.equal(context.accountingConfigured, true);
    assert.equal(context.commercialAvailable, true);
    const stranger = await call(f, () => deposits.depositContext(req(f, approver, {}, { accountId: main.id }))) as any;
    assert.deepEqual(stranger.sessions, [], 'solo las jornadas de quien consulta');
  });

  await t.test('25 un cliente sin cuentas sigue operando préstamos: ninguna tabla de préstamos referencia cuentas', async () => {
    const lone = await customer(f);
    const list = await call(f, () => accounts.clientAccounts(req(f, f.ownerId, {}, { clientId: lone }))) as any;
    assert.deepEqual(list.items, []);
    const columns = (await pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema='public'
      AND column_name='account_id' AND table_name IN ('loans','payments','payment_allocations','installments','loan_disbursements')`)).rows;
    assert.deepEqual(columns, []);
  });
});
