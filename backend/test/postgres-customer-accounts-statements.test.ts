import { expiredAccountSubscription } from './helpers/expired-account-subscription.js';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cuentas de Clientes fase 2D (168) sobre PostgreSQL desechable: estados de
 * cuenta derivados del subledger con depósitos, retiros y reversos reales
 * (Caja, Contabilidad, MOV), períodos históricos con movimientos sintéticos
 * TEST_* registrados solo en esta base, emisión numerada con snapshot
 * inmutable, reimpresión íntegra, consulta propia por vínculo confirmado y
 * aislamiento. Ninguna prueba toca la base persistente.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts168-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-statements');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 168: estados de cuenta de cuentas de clientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const operations = await import('../src/modules/accounts/account-operation.service.js');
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
  async function openSession(f: Fixture, responsible: string, fund = FUND, operationalDate?: string) {
    const date = operationalDate ?? await today(f);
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
  const wbody = (clientId: string, amount: string, delivered: Array<[string, number]> = [], extra: Record<string, unknown> = {}, target = f) => ({
    holderClientId: clientId, amount, idempotencyKey: randomUUID(), deliveredLines: lines(target, delivered), ...extra
  });
  const withdraw = (account: string, payload: Record<string, unknown>, actor = teller, target = f) =>
    call(target, () => withdrawals.createWithdrawal(req(target, actor, payload, { accountId: account }))) as Promise<any>;
  const requestOp=(account:{id:string;clientId:string},kind:string,amount:string,originalId?:string,actor=teller,target=f)=>
    call(target,()=>operations.requestOperation(req(target,actor,{kind,amount,holderClientId:account.clientId,originalId,
      reason:'Corrección documentada',evidence:'Acta de devolución y documento verificado',idempotencyKey:randomUUID()},{accountId:account.id}))) as Promise<any>;
  const approveOp=(o:any,actor=approver)=>call(f,()=>operations.decideOperation(req(f,actor,{version:o.version,reason:'Evidencia verificada'},{operationId:o.id}),'approve')) as Promise<any>;
  const executeOp=(o:any,amountLines:Array<[string,number]>,actor=teller,key=randomUUID())=>call(f,()=>operations.executeOperation(req(f,actor,
    {version:o.version,idempotencyKey:key,lines:lines(f,amountLines),cashConfirmed:true,evidence:'Devolución física contada y firmada'}, {operationId:o.id}))) as Promise<any>;
  const statements = await import('../src/modules/accounts/account-statement.service.js');
  const { sha256Hex, canonicalJson } = await import('../src/modules/accounts/account-statement.rules.js');

  // Tipos sintéticos solo de esta base desechable: fechas operativas pasadas sin Caja ni asientos.
  await pool.query(`INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES
    ('TEST_CREDIT','Crédito sintético de prueba','CREDIT','ADJUSTMENT','ENABLED',false),
    ('TEST_DEBIT','Débito sintético de prueba','DEBIT','ADJUSTMENT','ENABLED',false)
    ON CONFLICT (code) DO NOTHING`);

  const rq = (target: Fixture, actor: string, options: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> }) => {
    const value = req(target, actor, options.body ?? {}, options.params ?? {});
    value.query = (options.query ?? {}) as Request['query'];
    return value;
  };
  const shift = (date: string, days: number) => {
    const [y, m, d] = date.split('-').map(Number) as [number, number, number];
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  };
  const view = (accountId: string, from: string, to: string, extra: Record<string, string> = {}, target = f, actor = f.ownerId) =>
    call(target, () => statements.accountStatement(rq(target, actor, { params: { accountId }, query: { from, to, ...extra } }))) as Promise<any>;
  const issue = async (accountId: string, from: string, to: string, key: string = randomUUID(), target = f, actor = f.ownerId) =>
    (await call(target, () => statements.issueStatement(rq(target, actor, { params: { accountId }, body: { from, to, idempotencyKey: key } }))) as any);
  function capture() {
    const headers: Record<string, string> = {};
    let body: Buffer | undefined;
    const res = { setHeader: (name: string, value: unknown) => { headers[name] = String(value); }, send: (data: Buffer) => { body = data; } };
    return { res: res as unknown as import('express').Response, read: () => ({ headers, body: body! }) };
  }
  async function download(statementId: string, target = f, actor = f.ownerId, query: Record<string, string> = {}) {
    const output = capture();
    await call(target, () => statements.statementPdf(rq(target, actor, { params: { statementId }, query }), output.res));
    return output.read();
  }
  const synthetic = (target: Fixture, accountId: string, direction: 'CREDIT' | 'DEBIT', amount: string, date: string, actor: string,
    reversalOf: string | null = null) => withBranch(target, () => withTenant(target.tenantId, c => ledger.postMovement(c, {
    tenantId: target.tenantId, accountId, movementType: direction === 'CREDIT' ? 'TEST_CREDIT' : 'TEST_DEBIT', direction, amount,
    currency: 'DOP', operationalDate: date, actorId: actor, sourceModule: 'tests', sourceType: 'statement_fixture',
    idempotencyKey: randomUUID(), documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: `SYN-${randomUUID().slice(0, 8)}` }],
    reversalOf, consumedHoldId: null })));
  const ledgerAt = async (accountId: string, date: string, target = f) =>
    (await sql(target, 'SELECT customer_account_ledger_balance_162($1,$2,$3::date)::text AS v', [target.tenantId, accountId, date])).rows[0].v as string;
  const current = async (accountId: string) =>
    ((await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId })))) as any).ledgerBalance as string;
  const sum = (values: Array<string | null>) => values.filter(Boolean).reduce((total, value) => {
    const [whole, fraction = '00'] = value!.split('.');
    return total + BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  }, 0n);
  const cents = (value: string) => sum([value.startsWith('-') ? null : value]) - sum([value.startsWith('-') ? value.slice(1) : null]);
  const audits = async (action: string, target = f) =>
    (await sql(target, 'SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action=$2', [target.tenantId, action])).rows[0].n as number;
  const reconcile = async () => {
    const result = await call(f, () => ledger.ledgerReconciliation(req(f, f.ownerId))) as any;
    assert.equal(result.status, 'RECONCILED');
  };

  await openSession(f, teller);
  const day = await today(f);

  await t.test('1 y 5: cuenta sin movimientos y período sin actividad, sin transacciones inventadas', async () => {
    const empty = await activeAccount();
    const result = await view(empty.id, shift(day, -30), day);
    assert.deepEqual(result.summary, { openingBalance: '0.00', totalCredits: '0.00', totalDebits: '0.00', closingBalance: '0.00',
      movementCount: 0, creditCount: 0, debitCount: 0 });
    assert.deepEqual(result.items, []);
    assert.equal(result.availableBalanceHistorical, false);
    const issued = await issue(empty.id, shift(day, -30), day);
    assert.equal(issued.status, 201);
    assert.equal(issued.body.documentPages, 1);
    assert.match(issued.body.statementNumber, /^EDC-\d{4}-\d{6}$/);
    const file = await download(issued.body.id);
    assert.equal(sha256Hex(file.body), issued.body.documentSha256);
    assert.ok(file.body.toString('latin1').includes('(Sin movimientos en el per\\355odo.'));
    // Cifras correctas pero un snapshot que no es el de esta fila: la base lo rechaza.
    await rejects(sql(f, `INSERT INTO customer_account_statements(id,tenant_id,account_id,statement_number,period_from,period_to,currency,
        opening_balance,total_credits,total_debits,closing_balance,movement_count,last_sequence,template_version,snapshot,snapshot_sha256,
        document_sha256,document_pages,document_bytes,issued_via,idempotency_key,request_fingerprint,issued_by)
      SELECT gen_random_uuid(),tenant_id,account_id,'EDC-COPIA-1',period_from,period_to,currency,opening_balance,total_credits,total_debits,
        closing_balance,movement_count,last_sequence,template_version,snapshot,snapshot_sha256,document_sha256,document_pages,document_bytes,
        'STAFF',gen_random_uuid(),repeat('b',64),issued_by FROM customer_account_statements WHERE id=$1`, [issued.body.id]),
    'ACCOUNT_STATEMENT_SNAPSHOT_MISMATCH');
  });

  // Cuenta con depósitos, retiros y ambos reversos reales (Caja, Contabilidad, MOV, CJ/EG).
  const real = await activeAccount();
  const d1 = await fund(real, '5000.00', [['2000.00', 2], ['1000.00', 1]]);
  const w1 = await withdraw(real.id, wbody(real.clientId, '1000.00', [['1000.00', 1]]));
  const d2 = await fund(real, '2000.00', [['2000.00', 1]]);
  await executeOp(await approveOp(await requestOp(real, 'DEPOSIT_REVERSAL', '2000.00', d2.id)), [['2000.00', 1]]);
  const w2 = await withdraw(real.id, wbody(real.clientId, '500.00', [['500.00', 1]]));
  await executeOp(await approveOp(await requestOp(real, 'WITHDRAWAL_REVERSAL', '500.00', w2.id)), [['500.00', 1]]);

  await t.test('2, 3, 4, 6, 10, 11 y 23: depósitos, retiros y reversos de un día, conciliados y sin duplicar', async () => {
    const result = await view(real.id, day, day);
    assert.deepEqual(result.items.map((item: any) => item.kind),
      ['DEPOSIT', 'WITHDRAWAL', 'DEPOSIT', 'DEPOSIT_REVERSAL', 'WITHDRAWAL', 'WITHDRAWAL_REVERSAL']);
    assert.deepEqual(result.items.map((item: any) => item.concept), ['Depósito en efectivo', 'Retiro en efectivo', 'Depósito en efectivo',
      'Reverso de depósito', 'Retiro en efectivo', 'Reverso de retiro']);
    assert.deepEqual(result.summary, { openingBalance: '0.00', totalCredits: '7500.00', totalDebits: '3500.00', closingBalance: '4000.00',
      movementCount: 6, creditCount: 3, debitCount: 3 });
    assert.equal(result.summary.closingBalance, await current(real.id));
    assert.equal(result.summary.closingBalance, await ledgerAt(real.id, day));
    // Saldo inicial + créditos − débitos = saldo final, y la última fila termina en el saldo final.
    assert.equal(sum(result.items.map((i: any) => i.credit)), cents(result.summary.totalCredits));
    assert.equal(sum(result.items.map((i: any) => i.debit)), cents(result.summary.totalDebits));
    assert.equal(cents(result.summary.openingBalance) + cents(result.summary.totalCredits) - cents(result.summary.totalDebits),
      cents(result.summary.closingBalance));
    assert.equal(result.items.at(-1).balanceAfter, result.summary.closingBalance);
    for (const item of result.items) assert.match(item.voucher, /^MOV-/);
    assert.deepEqual(result.items.map((item: any) => item.cashOperation.slice(0, 2)), ['CJ', 'EG', 'CJ', 'EG', 'EG', 'CJ']);
    assert.equal(result.items[0].voucher, d1.voucherNumber);
    assert.equal(result.items[1].voucher, w1.voucherNumber);
    // Trazabilidad original ↔ compensación; el original conserva su efecto (no se elimina ni se cuenta dos veces).
    assert.equal(result.items[3].original.voucher, result.items[2].voucher);
    assert.equal(result.items[2].reversedBy.voucher, result.items[3].voucher);
    assert.equal(result.items[5].original.voucher, result.items[4].voucher);
    assert.equal(result.items[0].reversedBy, null);
    assert.ok('note' in result.items[0], 'el personal ve la nota del operador');
    // Filtros: solo el detalle; el resumen sigue siendo el período completo.
    const compensations = await view(real.id, day, day, { nature: 'COMPENSATION' });
    assert.equal(compensations.total, 2);
    assert.deepEqual(compensations.filtered, { total: 2, credits: '500.00', debits: '2000.00' });
    assert.deepEqual(compensations.summary, result.summary);
    assert.equal((await view(real.id, day, day, { nature: 'REVERSED' })).total, 2);
    assert.equal((await view(real.id, day, day, { nature: 'ORIGINAL' })).total, 4);
    assert.equal((await view(real.id, day, day, { direction: 'DEBIT' })).total, 3);
    assert.equal((await view(real.id, day, day, { type: 'CASH_DEPOSIT' })).total, 3);
    await reconcile();
    const issued = await issue(real.id, day, day);
    const detail = await call(f, () => statements.statementDetail(rq(f, f.ownerId, { params: { statementId: issued.body.id } }))) as any;
    assert.equal(detail.snapshot.movements.length, 6);
    assert.equal(detail.snapshot.summary.closingBalance, '4000.00');
    assert.ok((await download(issued.body.id)).body.toString('latin1').includes('(Reverso de dep\\363sito)'));
    await reconcile();
  });

  await t.test('futuro, cuenta sin activar, licencia comercial e idempotencia de la emisión', async () => {
    const proposed = await call(f, () => statements.accountStatement(rq(f, f.ownerId, { params: { accountId: real.id } }))) as any;
    assert.deepEqual(proposed.period, { from: `${day.slice(0, 8)}01`, to: day }, 'sin período: mes en curso de la empresa');
    await rejects(view(real.id, day, shift(day, 1)), 'ACCOUNT_STATEMENT_PERIOD_FUTURE', 422);
    await rejects(issue(real.id, day, shift(day, 1)), 'ACCOUNT_STATEMENT_PERIOD_FUTURE', 422);
    const waiting = await customer(f);
    const pending = (await call(f, () => accounts.requestAccount(req(f, manager, { productId: direct.id, clientId: waiting,
      idempotencyKey: randomUUID() }))) as any).body;
    await rejects(view(pending.id, day, day), 'ACCOUNT_STATEMENT_NOT_AVAILABLE', 409);
    await rejects(issue(pending.id, day, day), 'ACCOUNT_STATEMENT_NOT_AVAILABLE', 409);
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(f,text,values),f.tenantId);
    clearSimulation(f.tenantId);
    try {
      const expired=await issue(real.id,day,day);
      assert.equal(expired.status,201,'la emisión histórica autorizada se conserva tras expirar');
      assert.equal((await view(real.id, day, day)).summary.movementCount, 6, 'la consulta histórica no depende de la licencia');
    } finally { await restoreSubscription(); await simulate(f); }
    const key = randomUUID();
    const first = await issue(real.id, day, day, key);
    const again = await issue(real.id, day, day, key);
    assert.deepEqual([again.status, again.body.id, again.body.replayed], [200, first.body.id, true]);
    await rejects(issue(real.id, shift(day, -1), day, key), 'IDEMPOTENCY_CONFLICT', 409);
    const shared = randomUUID();
    const same = await Promise.all([1, 2, 3].map(() => issue(real.id, day, day, shared)));
    assert.equal(new Set(same.map(result => result.body.id)).size, 1, 'misma clave simultánea: un documento');
    const distinct = await Promise.all([1, 2, 3].map(() => issue(real.id, day, day)));
    const numbers = distinct.map(result => result.body.statementNumber);
    assert.equal(new Set(numbers).size, 3, 'claves distintas simultáneas: números distintos');
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_statements WHERE tenant_id=$1 AND statement_number=ANY($2)`,
      [f.tenantId, numbers])).rows[0].n, 3);
  });

  // Historia sintética: miles de movimientos anteriores y un cambio de año.
  const history = await activeAccount();
  await sql(f, `INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
      operational_date,created_by,source_module,source_type,idempotency_key,request_fingerprint,document_references)
    SELECT $1,$2,1,'TEST_CREDIT','CREDIT',1.25,'DOP',date '2025-01-01' + (i % 300),$3,'tests','statement_fixture',
      gen_random_uuid(),md5(i::text)||md5('x'||i::text),'[]'::jsonb FROM generate_series(1,3000) i`, [f.tenantId, history.id, teller]);
  await synthetic(f, history.id, 'CREDIT', '100.00', '2025-12-30', teller);
  await synthetic(f, history.id, 'DEBIT', '40.00', '2025-12-31', teller);
  await synthetic(f, history.id, 'CREDIT', '10.50', '2026-01-01', teller);
  await synthetic(f, history.id, 'DEBIT', '0.50', '2026-01-02', teller);

  await t.test('7 y 9: período entre años con saldo inicial histórico tras 3,000 movimientos', async () => {
    const started = performance.now();
    const result = await view(history.id, '2025-12-31', '2026-01-01');
    const elapsed = performance.now() - started;
    assert.equal(result.summary.openingBalance, '3850.00');
    assert.equal(result.summary.openingBalance, await ledgerAt(history.id, '2025-12-30'));
    assert.deepEqual([result.summary.totalCredits, result.summary.totalDebits, result.summary.closingBalance], ['10.50', '40.00', '3820.50']);
    assert.equal(result.summary.closingBalance, await ledgerAt(history.id, '2026-01-01'));
    assert.deepEqual(result.items.map((item: any) => [item.operationalDate, item.balanceAfter]),
      [['2025-12-31', '3810.00'], ['2026-01-01', '3820.50']]);
    assert.ok(elapsed < 5000, `consulta acotada: ${elapsed.toFixed(0)} ms`);
  });

  await t.test('12: historial paginado con saldo posterior continuo entre páginas y tope del documento', async () => {
    const one = await view(history.id, '2025-01-01', '2025-12-31', { pageSize: '100', page: '1' });
    const two = await view(history.id, '2025-01-01', '2025-12-31', { pageSize: '100', page: '2' });
    const last = await view(history.id, '2025-01-01', '2025-12-31', { pageSize: '100', page: '31' });
    assert.equal(one.total, 3002);
    assert.equal(one.items.length, 100);
    assert.equal(cents(two.items[0].balanceAfter) - cents(one.items[99].balanceAfter), 125n);
    assert.equal(last.items.at(-1).balanceAfter, one.summary.closingBalance);
    assert.equal(one.issuable, false);
    await rejects(issue(history.id, '2025-01-01', '2025-12-31'), 'ACCOUNT_STATEMENT_TOO_LARGE', 422);
  });

  await t.test('13, 14 y 15: PDF multipágina, reimpresión idéntica e integridad del documento', async () => {
    const paged = await activeAccount();
    for (let i = 0; i < 60; i += 1) await synthetic(f, paged.id, 'CREDIT', `${10 + i}.15`, shift('2026-09-01', i % 28), teller);
    const issued = await issue(paged.id, '2026-09-01', '2026-09-30');
    assert.ok(issued.body.documentPages >= 2, `páginas ${issued.body.documentPages}`);
    const original = await download(issued.body.id);
    assert.equal(original.headers['Content-Type'], 'application/pdf');
    assert.match(original.headers['Content-Disposition'] ?? '', /attachment; filename="EDC-/);
    assert.equal(sha256Hex(original.body), issued.body.documentSha256);
    // Un movimiento posterior dentro del período: la consulta nueva cambia, el documento emitido no.
    await synthetic(f, paged.id, 'CREDIT', '1.00', '2026-09-15', teller);
    assert.equal((await view(paged.id, '2026-09-01', '2026-09-30')).summary.movementCount, 61);
    const reprint = await download(issued.body.id, f, f.ownerId, { disposition: 'inline' });
    assert.equal(sha256Hex(reprint.body), sha256Hex(original.body));
    assert.match(reprint.headers['Content-Disposition'] ?? '', /^inline/);
    const detail = await call(f, () => statements.statementDetail(rq(f, f.ownerId, { params: { statementId: issued.body.id } }))) as any;
    assert.equal(detail.snapshot.summary.movementCount, 60);
    assert.equal(sha256Hex(canonicalJson(detail.snapshot)), detail.snapshotSha256);
    const supplement = async (format: string, fx = f) => {
      const output = capture();
      await call(fx, () => statements.statementExport(rq(fx, fx.ownerId, {
        params: { statementId: issued.body.id }, query: { format }
      }), output.res));
      return output.read();
    };
    const csv = await supplement('csv');
    assert.equal(csv.headers['Cache-Control'], 'private, no-store');
    assert.equal((String(csv.body).match(new RegExp(issued.body.statementNumber, 'g')) ?? []).length, 60,
      'el CSV sale del documento emitido, no de la vista actual de 61 movimientos');
    const excel = await supplement('xlsx');
    const sheet = strFromU8(unzipSync(new Uint8Array(excel.body))['xl/worksheets/sheet1.xml']!);
    assert.ok(sheet.includes(`<v>${Number(detail.snapshot.summary.closingBalance)}</v>`),
      'el Excel conserva el saldo final emitido como número');
    assert.equal((await audits('ACCOUNT_STATEMENT_DATA_DOWNLOADED')), 2);
    await rejects(supplement('csv', await fixture('estado-export-ajeno')), 'ACCOUNT_STATEMENT_NOT_FOUND', 404);
    const list = await call(f, () => statements.accountStatements(rq(f, f.ownerId, { params: { accountId: paged.id } }))) as any;
    assert.deepEqual(list.items.map((item: any) => item.id), [issued.body.id]);
    assert.ok(list.items[0].issuedByName);
    assert.equal(await audits('ACCOUNT_STATEMENT_ISSUED') >= 1, true);
    assert.ok(await audits('ACCOUNT_STATEMENT_DOWNLOADED') >= 2);
    // Inmutable para el runtime y para el dueño; cifras y snapshot comprobados por la base.
    await rejects(sql(f, 'UPDATE customer_account_statements SET opening_balance=opening_balance WHERE id=$1', [issued.body.id]),
      'ACCOUNT_STATEMENT_IMMUTABLE');
    await rejects(sql(f, 'DELETE FROM customer_account_statements WHERE id=$1', [issued.body.id]), 'ACCOUNT_STATEMENT_IMMUTABLE');
    const forge = (changes: string) => sql(f, `INSERT INTO customer_account_statements(id,tenant_id,account_id,statement_number,period_from,
        period_to,currency,opening_balance,total_credits,total_debits,closing_balance,movement_count,last_sequence,template_version,snapshot,
        snapshot_sha256,document_sha256,document_pages,document_bytes,issued_via,idempotency_key,request_fingerprint,issued_by)
      SELECT x.id, s.tenant_id, s.account_id, 'EDC-FALSO-' || left(x.id::text, 8), s.period_from, s.period_to, s.currency, ${changes},
        s.movement_count, s.last_sequence, s.template_version,
        jsonb_set(jsonb_set(jsonb_set(s.snapshot, '{statementId}', to_jsonb(x.id::text)), '{statementNumber}', to_jsonb('EDC-FALSO-' || left(x.id::text, 8))),
          '{issuedAt}', to_jsonb(to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))),
        s.snapshot_sha256, s.document_sha256, s.document_pages, s.document_bytes, 'STAFF', gen_random_uuid(), repeat('a',64), s.issued_by
      FROM customer_account_statements s, (SELECT gen_random_uuid() AS id) x WHERE s.id=$1`, [issued.body.id]);
    await rejects(forge('s.opening_balance + 1, s.total_credits, s.total_debits, s.closing_balance + 1'), 'ACCOUNT_STATEMENT_TOTALS_MISMATCH');
    // Las cifras del snapshot ya no son las del período (se añadió un movimiento): la base lo rechaza.
    await rejects(forge(`customer_account_ledger_balance_162(s.tenant_id,s.account_id,s.period_from-1), s.total_credits + 1.00,
      s.total_debits, s.closing_balance + 1.00`), 'ACCOUNT_STATEMENT_TOTALS_MISMATCH');
    // Corrupción administrativa simulada solo aquí: la reimpresión no entrega un documento que no puede demostrar idéntico.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE customer_account_statements DISABLE TRIGGER customer_account_statements_immutable_168');
      await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [f.tenantId]);
      await client.query(`UPDATE customer_account_statements SET snapshot=jsonb_set(snapshot,'{holder,name}','"Otra persona"') WHERE id=$1`,
        [issued.body.id]);
      await client.query('ALTER TABLE customer_account_statements ENABLE TRIGGER customer_account_statements_immutable_168');
      await client.query('COMMIT');
    } finally { client.release(); }
    await rejects(download(issued.body.id), 'ACCOUNT_STATEMENT_INTEGRITY_FAILED', 409);
    await rejects(supplement('xlsx'), 'ACCOUNT_STATEMENT_INTEGRITY_FAILED', 409);
  });

  await t.test('8: zona horaria de la empresa decide el día operativo y el límite de futuro', async () => {
    const g = await fixture('zona-horaria');
    await pool.query(`UPDATE organizations SET timezone='Pacific/Kiritimati' WHERE id=$1`, [g.tenantId]);
    for (const actor of [g.ownerId, g.officerId]) await declare(g, actor);
    const prod = await product(g, 'AHO-TZ');
    const account = await activeAccount(g, prod.id, { manager: g.officerId, approver: g.ownerId });
    const local = await today(g);
    const utc = (await pool.query(`SELECT (now() AT TIME ZONE 'UTC')::date::text AS d`)).rows[0].d as string;
    assert.ok(local >= utc, 'UTC+14 nunca va por detrás del día UTC');
    await synthetic(g, account.id, 'CREDIT', '25.00', local, g.ownerId);
    const result = await view(account.id, local, local, {}, g, g.ownerId);
    assert.equal(result.today, local);
    assert.equal(result.summary.closingBalance, '25.00');
    const expected = (await pool.query(`SELECT to_char(recorded_at AT TIME ZONE 'Pacific/Kiritimati','YYYY-MM-DD HH24:MI') AS v
      FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2`, [g.tenantId, account.id])).rows[0].v;
    assert.equal(result.items[0].recordedAt, expected);
    await rejects(view(account.id, local, shift(local, 1), {}, g, g.ownerId), 'ACCOUNT_STATEMENT_PERIOD_FUTURE', 422);
    const issued = await issue(account.id, local, local, randomUUID(), g, g.ownerId);
    assert.equal(issued.body.periodTo, local);
  });

  // Consulta propia: titular con vínculo confirmado.
  const holderUser = await member(f, 'titular-portal');
  await call(f, () => identity.createLink(req(f, manager, { userId: holderUser, clientId: real.clientId, reason: 'Titular verificado' })));
  const mine = (path: 'myAccountStatement' | 'myAccountStatements', accountId: string, query: Record<string, string> = {}, actor = holderUser) =>
    call(f, () => statements[path](rq(f, actor, { params: { accountId }, query }))) as Promise<any>;

  await t.test('19 y 22: titular con vínculo confirmado consulta, emite y descarga sin datos internos ni documento completo', async () => {
    const result = await mine('myAccountStatement', real.id, { from: day, to: day });
    assert.equal(result.summary.closingBalance, '4000.00');
    for (const item of result.items) {
      assert.equal('note' in item, false);
      assert.equal('createdBy' in item || 'accountingEventId' in item, false);
    }
    const issued = await call(f, () => statements.issueMyStatement(rq(f, holderUser, { params: { accountId: real.id },
      body: { from: day, to: day, idempotencyKey: randomUUID() } }))) as any;
    assert.equal(issued.status, 201);
    assert.equal(issued.body.issuedVia, 'SELF_SERVICE');
    assert.equal('issuedByName' in issued.body, false);
    const list = await mine('myAccountStatements', real.id);
    assert.ok(list.items.length >= 2);
    for (const item of list.items) assert.equal('issuedByName' in item || 'issuedBy' in item, false);
    const output = capture();
    await call(f, () => statements.myStatementPdf(rq(f, holderUser, { params: { accountId: real.id, statementId: issued.body.id } }), output.res));
    const file = output.read();
    assert.equal(sha256Hex(file.body), issued.body.documentSha256);
    const document = (await sql(f, 'SELECT document_number AS v FROM clients WHERE tenant_id=$1 AND id=$2', [f.tenantId, real.clientId])).rows[0].v as string;
    const detail = await call(f, () => statements.statementDetail(rq(f, f.ownerId, { params: { statementId: issued.body.id } }))) as any;
    assert.equal(detail.snapshot.holder.identification, `${'•'.repeat(7)}${document.slice(-4)}`);
    assert.equal(JSON.stringify(detail.snapshot).includes(document), false, 'el snapshot no guarda el documento completo');
    assert.equal(file.body.toString('latin1').includes(document), false, 'el PDF no muestra el documento completo');
    assert.equal('issuedBy' in detail.snapshot, false);
  });

  await t.test('17, 18 y 20: tenant incorrecto, cuenta ajena y vínculo sin confirmar responden como inexistentes', async () => {
    const foreign = await activeAccount();
    await rejects(mine('myAccountStatement', foreign.id, { from: day, to: day }), 'ACCOUNT_NOT_FOUND', 404);
    const foreignStatement = await issue(foreign.id, day, day);
    const output = capture();
    await rejects(call(f, () => statements.myStatementPdf(rq(f, holderUser, { params: { accountId: real.id,
      statementId: foreignStatement.body.id } }), output.res)), 'ACCOUNT_STATEMENT_NOT_FOUND', 404);
    // Vínculo solo propuesto (declaración propia) no concede la vista.
    const proposed = await member(f, 'titular-propuesto');
    await declare(f, proposed, { statement: 'HAS_RELATIONSHIPS', relations: [{ clientId: foreign.clientId, relationship: 'SELF' }] });
    await rejects(mine('myAccountStatement', foreign.id, { from: day, to: day }, proposed), 'ACCOUNT_NOT_FOUND', 404);
    // Otra empresa: ni la cuenta ni el documento existen para ella.
    const other = await fixture('estados-ajena');
    await rejects(view(real.id, day, day, {}, other, other.ownerId), 'ACCOUNT_NOT_FOUND', 404);
    await rejects(download(foreignStatement.body.id, other, other.ownerId), 'ACCOUNT_STATEMENT_NOT_FOUND', 404);
    await rejects(call(other, () => statements.statementDetail(rq(other, other.ownerId, { params: { statementId: foreignStatement.body.id } }))),
      'ACCOUNT_STATEMENT_NOT_FOUND', 404);
    const client = await pool.connect();
    try {
      await client.query(`SELECT set_config('app.tenant_id','',false)`);
      assert.equal((await client.query('SELECT count(*)::int AS n FROM customer_account_statements')).rows[0].n, 0, 'sin contexto no hay filas');
    } finally { client.release(); }
  });

  await t.test('21: cuenta cerrada conserva su historial y su estado de cuenta', async () => {
    const closing = await activeAccount();
    await fund(closing, '1000.00', [['1000.00', 1]]);
    await withdraw(closing.id, wbody(closing.clientId, '1000.00', [['1000.00', 1]]));
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: closing.id }))) as any;
    const closed = await call(f, () => accounts.closeAccount(req(f, manager, { version: detail.version, reason: 'Cierre a solicitud' },
      { accountId: closing.id }))) as any;
    assert.equal(closed.status, 'CLOSED');
    const result = await view(closing.id, day, day);
    assert.deepEqual([result.status, result.summary.movementCount, result.summary.closingBalance], ['CLOSED', 2, '0.00']);
    const issued = await issue(closing.id, day, day);
    const record = await call(f, () => statements.statementDetail(rq(f, f.ownerId, { params: { statementId: issued.body.id } }))) as any;
    assert.equal(record.snapshot.account.statusLabel, 'Cerrada');
  });

  await t.test('24: préstamos independientes de cuentas; estados de cuenta no tocan préstamos ni pagos', async () => {
    const columns = await pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements') AND column_name='account_id'`);
    assert.equal(columns.rows.length, 0);
    const references = await pool.query(`SELECT count(*)::int AS n FROM pg_constraint WHERE confrelid='public.customer_account_statements'::regclass`);
    assert.equal(references.rows[0].n, 0, 'nada referencia los estados de cuenta');
    const borrower = await customer(f);
    assert.equal((await sql(f, 'SELECT count(*)::int AS n FROM customer_account_parties WHERE tenant_id=$1 AND client_id=$2',
      [f.tenantId, borrower])).rows[0].n, 0, 'un cliente sin cuentas sigue siendo un cliente válido para préstamos');
  });
});
