import assert from 'node:assert/strict';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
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

test('PostgreSQL 165: integridad, aprobación y compensaciones de cuentas', { skip: !enabled }, async (t) => {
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
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_update_guard_162; ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_withdrawals DISABLE TRIGGER customer_account_withdrawal_update_guard_164');
      await client.query(`UPDATE customer_account_holds h SET created_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        FROM customer_account_withdrawals w WHERE w.tenant_id=$1 AND w.id=$2 AND h.tenant_id=w.tenant_id AND h.id=w.hold_id`,
      [target.tenantId, withdrawalId]);
      await client.query(`UPDATE customer_account_withdrawals SET requested_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        WHERE tenant_id=$1 AND id=$2`, [target.tenantId, withdrawalId]);
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_update_guard_162; ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');
      await client.query('ALTER TABLE customer_account_withdrawals ENABLE TRIGGER customer_account_withdrawal_update_guard_164');
    }));
  }

  await openSession(f, teller);
  const main = await activeAccount();
  await fund(main, '20000.00', [['2000.00', 10]]);
  const big = await activeAccount(f, controlled.id);
  await fundBelowThreshold(big, 8);

  const requestOp=(account:{id:string;clientId:string},kind:string,amount:string,originalId?:string,actor=teller,target=f)=>
    call(target,()=>operations.requestOperation(req(target,actor,{kind,amount,holderClientId:account.clientId,originalId,
      reason:'Corrección documentada',evidence:'Acta de devolución y documento verificado',idempotencyKey:randomUUID()},{accountId:account.id}))) as Promise<any>;
  const approveOp=(o:any,actor=approver)=>call(f,()=>operations.decideOperation(req(f,actor,{version:o.version,reason:'Evidencia verificada'},{operationId:o.id}),'approve')) as Promise<any>;
  const executeOp=(o:any,amountLines:Array<[string,number]>,actor=teller,key=randomUUID())=>call(f,()=>operations.executeOperation(req(f,actor,
    {version:o.version,idempotencyKey:key,lines:lines(f,amountLines),cashConfirmed:true,evidence:'Devolución física contada y firmada'}, {operationId:o.id}))) as Promise<any>;
  const ledgerAmount=async(id:string)=>(await balances(id)).ledgerBalance;
  const invariant=async()=>{
    const result=await call(f,()=>ledger.ledgerReconciliation(req(f,f.ownerId))) as any;
    assert.equal(result.status,'RECONCILED');assert.equal(result.unlinkedReversals,0);
  };
  await t.test('manual sobre pasivo rechazado, incluso OWNER y segundo aprobador',async()=>{
    const journal=await import('../src/modules/accounting/accounting-journal.service.js');
    const liability=(await sql(f,"SELECT account_id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='CUSTOMER_DEPOSITS_LIABILITY' LIMIT 1",[f.tenantId])).rows[0].account_id;
    const expense=(await sql(f,"SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='5300'",[f.tenantId])).rows[0].id;
    const r=req(f,f.ownerId,{entryType:'MANUAL',branchId:f.branchId,accountingDate:await today(f),description:'Manual prohibido sobre pasivo',
      lines:[{accountId:expense,debit:'1.00',credit:'0.00'},{accountId:liability,debit:'0.00',credit:'1.00'}]});
    r.get=((n:string)=>n.toLowerCase()==='idempotency-key'?randomUUID():undefined) as any;
    const draft=await call(f,()=>journal.createManualEntry(r)) as any;
    await assert.rejects(call(f,()=>journal.postManualEntry(req(f,f.officerId,{}, {manualEntryId:draft.id}))),/ACCOUNTING_ACCOUNT_SYSTEM_CONTROLLED/);
  });
  await t.test('depósito sobre umbral: solicitud no crea dinero; aprobación independiente; ejecución CJ/MOV',async()=>{
    const a=await activeAccount(f,controlled.id);const before=await ledgerAmount(a.id);
    let o=await requestOp(a,'DEPOSIT_APPROVAL','6000.00');assert.equal(o.status,'PENDING');assert.equal(o.hold_id,null);
    assert.equal(await ledgerAmount(a.id),before);
    await rejects(approveOp(o,teller),'ACCOUNT_OPERATION_SELF_APPROVAL',403);
    const decisions=await Promise.allSettled([approveOp(o),approveOp(o)]);assert.equal(decisions.filter(x=>x.status==='fulfilled').length,1);
    o=(decisions.find(x=>x.status==='fulfilled') as PromiseFulfilledResult<any>).value;
    await rejects(executeOp(o,[['2000.00',3]],approver),'ACCOUNT_OPERATION_SELF_APPROVAL',403);
    const key=randomUUID();const result=await executeOp(o,[['2000.00',3]],teller,key);
    assert.equal(result.status,'EXECUTED');assert.ok(result.deposit_id);assert.equal(await ledgerAmount(a.id),'6000.00');
    assert.equal((await executeOp(o,[['2000.00',3]],teller,key)).replayed,true);await invariant();
  });
  await t.test('reverso depósito completo: reserva, EG nuevo, inverso GL, MOV y original intacto',async()=>{
    const a=await activeAccount();const d=await fund(a,'2000.00',[['2000.00',1]]);
    const original=await sql(f,'SELECT to_jsonb(d) v FROM customer_account_deposits d WHERE tenant_id=$1 AND id=$2',[f.tenantId,d.id]);
    const o=await requestOp(a,'DEPOSIT_REVERSAL','2000.00',d.id);assert.ok(o.hold_id);
    const balance=await call(f,()=>ledger.accountBalance(req(f,teller,{}, {accountId:a.id}))) as any;assert.equal(balance.availableBalance,'0.00');
    const approved=await approveOp(o);const key=randomUUID();const result=await executeOp(approved,[['2000.00',1]],teller,key);
    assert.equal(result.status,'EXECUTED');assert.match(result.cash_sequence_code,/EG/);assert.ok(result.voucher);
    assert.equal(await ledgerAmount(a.id),'0.00');assert.equal((await executeOp(approved,[['2000.00',1]],teller,key)).replayed,true);
    assert.deepEqual((await sql(f,'SELECT to_jsonb(d) v FROM customer_account_deposits d WHERE tenant_id=$1 AND id=$2',[f.tenantId,d.id])).rows,original.rows);
    await rejects(requestOp(a,'DEPOSIT_REVERSAL','2000.00',d.id),'ACCOUNT_MOVEMENT_ALREADY_REVERSED');await invariant();
  });
  await t.test('reverso retiro con devolución física: CJ nuevo y crédito, no altera EG ni MOV original',async()=>{
    const a=await activeAccount();await fund(a,'3000.00',[['1000.00',3]]);const w=await withdraw(a.id,wbody(a.clientId,'1000.00',[['1000.00',1]]));
    let o=await requestOp(a,'WITHDRAWAL_REVERSAL','1000.00',w.id);o=await approveOp(o);
    const result=await executeOp(o,[['1000.00',1]]);assert.equal(result.status,'EXECUTED');assert.match(result.cash_sequence_code,/CJ/);
    assert.equal(await ledgerAmount(a.id),'3000.00');assert.notEqual(result.voucher.voucher_number,w.voucherNumber);await invariant();
  });
  await t.test('depósito gastado no produce sobregiro: caso auditable pendiente de regularización',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);await withdraw(a.id,wbody(a.clientId,'1000.00',[['1000.00',1]]));
    const o=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);assert.equal(o.status,'REVIEW_REQUIRED');assert.equal(o.hold_id,null);
    await rejects(approveOp(o),'ACCOUNT_OPERATION_TRANSITION_INVALID');assert.equal(await ledgerAmount(a.id),'0.00');await invariant();
  });
  await t.test('rechazo y cancelación liberan solo su reserva sin asiento ni efectivo',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);const o=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);
    await call(f,()=>operations.decideOperation(req(f,approver,{version:o.version,reason:'Solicitud rechazada'},{operationId:o.id}),'reject'));
    const balance=await call(f,()=>ledger.accountBalance(req(f,teller,{}, {accountId:a.id}))) as any;assert.equal(balance.heldBalance,'0.00');
    const next=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);await call(f,()=>operations.decideOperation(req(f,teller,{version:next.version,reason:'Cancelar solicitud'},{operationId:next.id}),'cancel'));
    assert.equal(await ledgerAmount(a.id),'1000.00');await invariant();
  });
  await t.test('vencimiento automático por tenant es idempotente; no permite ejecutar por retraso del job',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);const o=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);
    // Aging a synthetic fixture only; runtime cannot alter these identities.
    await withTenant(f.tenantId,async c=>{await c.query('ALTER TABLE customer_account_operations DISABLE TRIGGER account_operation_guard_165; ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_update_guard_162; ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await c.query("UPDATE customer_account_operations SET expires_at=now()-interval '1 minute' WHERE tenant_id=$1 AND id=$2",[f.tenantId,o.id]);
      await c.query("UPDATE customer_account_holds SET created_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute' WHERE tenant_id=$1 AND id=$2",[f.tenantId,o.hold_id]);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE; ALTER TABLE customer_account_operations ENABLE TRIGGER account_operation_guard_165; ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_update_guard_162; ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');});
    await rejects(executeOp(o,[['1000.00',1]]),'ACCOUNT_OPERATION_EXPIRED');
    const counts=await Promise.all([operations.expireAccountOperations(f.tenantId),operations.expireAccountOperations(f.tenantId)]);assert.equal(counts[0]+counts[1],1);
    assert.equal(await operations.expireAccountOperations(f.tenantId),0);assert.equal(await ledgerAmount(a.id),'1000.00');await invariant();
  });
  await t.test('depósitos pendientes: rechazo, cancelación y job real no crean saldo ni efectivo',async()=>{
    const a=await activeAccount(f,controlled.id);const before=await counts();
    for(const action of ['reject','cancel'] as const){
      const o=await requestOp(a,'DEPOSIT_APPROVAL','6000.00');
      await call(f,()=>operations.decideOperation(req(f,action==='reject'?approver:teller,{version:o.version,reason:'No recibir efectivo'},{operationId:o.id}),action));
    }
    const o=await requestOp(a,'DEPOSIT_APPROVAL','6000.00');
    await withTenant(f.tenantId,async c=>{
      await c.query('ALTER TABLE customer_account_operations DISABLE TRIGGER account_operation_guard_165');
      await c.query("UPDATE customer_account_operations SET expires_at=now()-interval '1 minute' WHERE tenant_id=$1 AND id=$2",[f.tenantId,o.id]);
      await c.query('SET CONSTRAINTS ALL IMMEDIATE; ALTER TABLE customer_account_operations ENABLE TRIGGER account_operation_guard_165');
    });
    const worker=await import('../src/modules/accounts/account-operation-worker.service.js');
    await worker.processAccountExpirations();await worker.processAccountExpirations();
    assert.equal((await sql(f,'SELECT status FROM customer_account_operations WHERE tenant_id=$1 AND id=$2',[f.tenantId,o.id])).rows[0].status,'EXPIRED');
    assert.equal((await sql(f,"SELECT count(*)::int AS n FROM customer_account_operation_events WHERE tenant_id=$1 AND operation_id=$2 AND status='EXPIRED'",[f.tenantId,o.id])).rows[0].n,1);
    assert.equal(await ledgerAmount(a.id),'0.00');assert.deepEqual(await counts(),before);await invariant();
  });
  await t.test('runtime no dueño: origen falsificado no confirma un hecho ni altera pasivo',async()=>{
    assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL,'El harness debe preparar un runtime real no propietario.');
    const {Client}=await import('pg');const rt=new Client({connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL});await rt.connect();
    const {recordExplicitAccountingEvent}=await import('../src/modules/accounting/accounting-ledger.service.js');
    const {allocateCommercialNumber}=await import('../src/modules/numbering/numbering.engine.js');
    try{
      const role=(await rt.query("SELECT rolsuper,rolbypassrls,has_schema_privilege('public','CREATE') ddl,pg_has_role(current_user,(SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid='public.customer_account_operations'::regclass),'MEMBER') member FROM pg_roles WHERE rolname=current_user")).rows[0];
      assert.equal(role.rolsuper,false);assert.equal(role.rolbypassrls,false);assert.equal(role.ddl,false);assert.equal(role.member,false);
      assert.equal(Number((await rt.query('SELECT count(*) FROM customer_account_operations')).rows[0].count),0);
      for(const statement of ['TRUNCATE customer_account_operations','DELETE FROM customer_account_operations',"UPDATE customer_account_operation_vouchers SET snapshot='{}'"])
        await assert.rejects(rt.query(statement),e=>(e as any).code==='42501');
      await rt.query('BEGIN');await rt.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.branch_scope_enabled','false',true)",[f.tenantId]);
      const account=await activeAccount();await fund(account,'1000.00',[['1000.00',1]]);
      const session=(await rt.query("SELECT id,branch_id,operational_date::text FROM cash_sessions WHERE tenant_id=$1 AND responsible_user_id=$2 AND status='OPEN' ORDER BY opened_at DESC LIMIT 1",[f.tenantId,teller])).rows[0];
      const liability=(await rt.query("SELECT account_id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='CUSTOMER_DEPOSITS_LIABILITY' AND status='ACTIVE' LIMIT 1",[f.tenantId])).rows[0].account_id;
      const cashier=(await rt.query("SELECT account_id FROM accounting_account_roles WHERE tenant_id=$1 AND role_code='CASHIER_CASH_CONTROL' AND status='ACTIVE' LIMIT 1",[f.tenantId])).rows[0].account_id;
      const code=await allocateCommercialNumber(rt,f.tenantId,'CASH_INCOME',session.operational_date);
      const fake=await cashRepository.createMovement(rt,{tenantId:f.tenantId,branchId:session.branch_id,sessionId:session.id,
       movementType:'CUSTOMER_ACCOUNT_DEPOSIT',direction:'INFLOW',category:'Intento sintético',amount:1,currency:'DOP',
       operationalDate:session.operational_date,reason:'Intento de origen falso',evidenceUrls:[],actorId:teller,idempotencyKey:randomUUID(),sequenceCode:code,
       sourceType:'customer_account_deposit',sourceId:randomUUID()});
      await recordExplicitAccountingEvent(rt,{tenantId:f.tenantId,operationType:'CUSTOMER_ACCOUNT_DEPOSIT',sourceType:'cash_movement',sourceId:fake.id,
       branchId:session.branch_id,currency:'DOP',amount:'1.00',operationalDate:session.operational_date,description:'Origen falso con formato válido',actorId:teller,
       lines:[{accountId:cashier,direction:'DEBIT',amount:'1.00',branchId:session.branch_id},{accountId:liability,direction:'CREDIT',amount:'1.00',branchId:f.branchId}]});
      await assert.rejects(rt.query('COMMIT'),e=>/ACCOUNT_(DEPOSIT_INCOMPLETE|LIABILITY_SOURCE_INCOMPLETE)/.test((e as any).message));
      await rt.query('ROLLBACK');await invariant();
    }finally{await rt.query('ROLLBACK');await rt.end();}
  });
  await t.test('retención administrativa impide devolución; no consume otros fondos reservados',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);
    await call(f,()=>ledger.placeHold(req(f,manager,{amount:'500.00',reason:'Embargo administrativo',idempotencyKey:randomUUID()}, {accountId:a.id})));
    const o=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);assert.equal(o.status,'REVIEW_REQUIRED');
    assert.equal((await balances(a.id)).heldBalance,'500.00');assert.equal(await ledgerAmount(a.id),'1000.00');
  });
  await t.test('evidencia y referencia válidas obligatorias; sin parámetros de origen del navegador',async()=>{
    const a=await activeAccount();const payload={kind:'DEPOSIT_APPROVAL',amount:'1000.00',holderClientId:a.clientId,reason:'Prueba',evidence:'Documento válido verificado',idempotencyKey:randomUUID()};
    await assert.rejects(call(f,()=>operations.requestOperation(req(f,teller,{...payload,source_type:'cash_movement'}, {accountId:a.id}))));
    await assert.rejects(call(f,()=>operations.requestOperation(req(f,teller,{...payload,evidence:''}, {accountId:a.id}))));
    await assert.rejects(call(f,()=>operations.requestOperation(req(f,teller,{...payload,kind:'DEPOSIT_REVERSAL',originalId:randomUUID()}, {accountId:a.id}))));
    assert.equal(await ledgerAmount(a.id),'0.00');
  });
  await t.test('incidente de entrega discutida permanece en revisión sin crédito ni CJ',async()=>{
    const a=await activeAccount();await fund(a,'2000.00',[['2000.00',1]]);const w=await withdraw(a.id,wbody(a.clientId,'1000.00',[['1000.00',1]]));
    const o=await call(f,()=>operations.requestOperation(req(f,teller,{kind:'WITHDRAWAL_REVERSAL',originalId:w.id,amount:'1000.00',holderClientId:a.clientId,
     reason:'Entrega discutida',evidence:'Acta de incidente; no se recibió devolución',reviewOnly:true,idempotencyKey:randomUUID()}, {accountId:a.id}))) as any;
    assert.equal(o.status,'REVIEW_REQUIRED');await rejects(approveOp(o),'ACCOUNT_OPERATION_TRANSITION_INVALID');assert.equal(await ledgerAmount(a.id),'1000.00');
  });
  await t.test('reversos simultáneos: solo una ejecución y una compensación financiera',async()=>{
    const a=await activeAccount();const d=await fund(a,'2000.00',[['2000.00',1]]);const o=await approveOp(await requestOp(a,'DEPOSIT_REVERSAL','2000.00',d.id));
    const done=await Promise.allSettled([executeOp(o,[['2000.00',1]]),executeOp(o,[['2000.00',1]])]);assert.equal(done.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(await ledgerAmount(a.id),'0.00');await invariant();
  });
  await t.test('fallo de comprobante revierte efectivo, numeración, asiento inverso y subledger juntos',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);const o=await approveOp(await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id));
    const atomicTables=['cash_movements','cash_denomination_movements','accounting_events','accounting_journal_entries',
      'accounting_journal_lines','customer_account_movements','customer_account_holds','customer_account_hold_events',
      'customer_account_operations','customer_account_operation_events','customer_account_operation_vouchers',
      'commercial_numbering_issues','audit_logs'];
    const snapshot=async()=>Promise.all(atomicTables.map(async table=>(await sql(f,
      `SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) AS hash FROM ${table} t WHERE tenant_id=$1`,[f.tenantId])).rows[0].hash));
    const before=await snapshot();
    await induce('customer_account_operation_vouchers','true',async()=>{await assert.rejects(executeOp(o,[['1000.00',1]]),/TEST_INDUCED_FAILURE_164/);});
    assert.equal(await ledgerAmount(a.id),'1000.00');assert.deepEqual(await snapshot(),before);
    assert.equal((await sql(f,'SELECT status FROM customer_account_holds WHERE tenant_id=$1 AND id=$2',[f.tenantId,o.hold_id])).rows[0].status,'ACTIVE');
    assert.equal((await executeOp(o,[['1000.00',1]])).status,'EXECUTED');await invariant();
  });
  await t.test('tenants aislados y permisos insuficientes no permiten decidir ni ejecutar',async()=>{
    const a=await activeAccount();const o=await requestOp(a,'DEPOSIT_APPROVAL','1000.00');
    const other=await fixture('other isolation');await rejects(call(other,()=>operations.operationDetail(req(other,other.ownerId,{}, {operationId:o.id}))),'ACCOUNT_OPERATION_NOT_FOUND',404);
    const insufficient=req(f,approver,{version:o.version,reason:'No autorizado'},{operationId:o.id});
    insufficient.auth={...(insufficient as any).auth,role:'USER',permissions:['accounts.view']} as any;
    await rejects(call(f,()=>operations.decideOperation(insufficient,'approve')),'ACCOUNT_OPERATION_FORBIDDEN',403);
  });
  await t.test('retiro aún no ejecutado: cancelar su reserva no genera reverso contable',async()=>{
    const a=await activeAccount(f,controlled.id);await fundBelowThreshold(a,2);
    const w=await withdraw(a.id,wbody(a.clientId,'6000.00'));await cancel(w,'No entregar efectivo');
    await rejects(requestOp(a,'WITHDRAWAL_REVERSAL','6000.00',w.id),'ACCOUNT_REVERSAL_ORIGINAL_INVALID');assert.equal(await ledgerAmount(a.id),'8000.00');await invariant();
  });
  await t.test('falta de efectivo real bloquea la devolución y conserva reserva, saldo e historia',async()=>{
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);
    const o=await approveOp(await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id));
    await openSession(f,teller,[]);
    await rejects(executeOp(o,[['1000.00',1]]),'CASH_WITHDRAWAL_INSUFFICIENT_CASH');
    assert.equal(await ledgerAmount(a.id),'1000.00');
    assert.equal((await sql(f,'SELECT status FROM customer_account_operations WHERE tenant_id=$1 AND id=$2',[f.tenantId,o.id])).rows[0].status,'APPROVED');
    await invariant();await openSession(f,teller);
  });
  await t.test('original en período cerrado: compensación en jornada actual sin reabrir historia',async()=>{
    // Separate zero-opening fixture: the canonical closing must reconcile Cash too.
    const target=await fixture('closed original');await liabilityRole(target);
    for(const actor of [target.ownerId,target.officerId,target.cashierId])await declare(target,actor);
    const prod=await product(target,'CLOSED');
    const a=await activeAccount(target,prod.id,{manager:target.ownerId,approver:target.officerId});
    await openSession(target,target.cashierId,[],'2000-01-15');
    await fund(a,'1000.00',[['1000.00',1]],target,target.cashierId);
    const w=await withdraw(a.id,wbody(a.clientId,'1000.00',[['1000.00',1]],{},target),target.cashierId,target);
    await openSession(target,target.cashierId,[]);
    const accountingRepository=await import('../src/modules/accounting/accounting.repository.js');
    const accounting=await import('../src/modules/accounting/accounting.service.js');
    const period=await withTenant(target.tenantId,c=>accountingRepository.periodForDate(c,target.tenantId,'2000-01-15'));
    await call(target,()=>accounting.closePeriod(req(target,target.ownerId,{reason:'Cierre histórico sintético'},{periodId:period.id})));
    const o=await requestOp(a,'WITHDRAWAL_REVERSAL','1000.00',w.id,target.cashierId,target);
    const approved=await call(target,()=>operations.decideOperation(req(target,target.officerId,{version:o.version,reason:'Evidencia verificada'},{operationId:o.id}),'approve')) as any;
    await call(target,()=>operations.executeOperation(req(target,target.cashierId,{version:approved.version,idempotencyKey:randomUUID(),
      lines:lines(target,[['1000.00',1]]),cashConfirmed:true,evidence:'Efectivo devuelto contado y firmado'},{operationId:o.id})));
    const actual=(await sql(target,'SELECT operational_date::text AS date,status FROM customer_account_operations WHERE tenant_id=$1 AND id=$2',[target.tenantId,o.id])).rows[0];
    assert.equal(actual.date,await today(target));assert.equal(actual.status,'EXECUTED');
    assert.equal((await sql(target,'SELECT status FROM accounting_periods WHERE tenant_id=$1 AND id=$2',[target.tenantId,period.id])).rows[0].status,'CLOSED');
    assert.equal((await call(target,()=>ledger.ledgerReconciliation(req(target,target.ownerId))) as any).status,'RECONCILED');
  });
  await t.test('vencimiento: reverso legítimo conserva SoD, reserva, idempotencia y libro conciliado',async()=>{
    const {devSimulation}=await import('../src/modules/subscriptions/dev-subscription.service.js');
    const {accountExitRequestAllowed}=await import('../src/modules/accounts/account-license.js');
    const a=await activeAccount();const d=await fund(a,'1000.00',[['1000.00',1]]);
    const sim=devSimulation(f.tenantId)!;const previous=sim.status;sim.status='CANCELLED';
    try{
      await rejects(requestOp(a,'DEPOSIT_APPROVAL','1000.00'),'ACCOUNTS_MODULE_UNAVAILABLE',403);
      const op=await requestOp(a,'DEPOSIT_REVERSAL','1000.00',d.id);
      assert.equal(await call(f,()=>withTenant(f.tenantId,c=>accountExitRequestAllowed(c,f.tenantId,{method:'POST',path:`/accounts/operations/${op.id}/execute`,body:{kind:'DEPOSIT_APPROVAL'}} as Request))),true,'manda el tipo persistido del reverso, no la declaración del navegador');
      await rejects(approveOp(op,teller),'ACCOUNT_OPERATION_SELF_APPROVAL',403);
      const approved=await approveOp(op);const key=randomUUID();
      const result=await executeOp(approved,[['1000.00',1]],teller,key);
      assert.equal(result.status,'EXECUTED');assert.equal(await ledgerAmount(a.id),'0.00');
      assert.equal((await executeOp(approved,[['1000.00',1]],teller,key)).replayed,true);
      assert.equal((await sql(f,'SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2',[f.tenantId,a.id])).rows[0].n,2);
      await invariant();
    }finally{sim.status=previous;}
  });

});
