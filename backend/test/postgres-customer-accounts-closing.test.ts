import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Cierre de cuentas con saldo en un paso (187) sobre PostgreSQL desechable: entrega del
 * saldo en caja o a otra cuenta del titular y cierre en la misma transacción, también por
 * debajo del saldo mínimo del producto; con doble control, solicitud aprobada por otra
 * persona y cierre después. Retiro y transferencia son los servicios reales (Caja,
 * contabilidad, comprobantes, auditoría). La base exige al COMMIT que un cierre no quede a
 * medias ni deje el mínimo sin exigir fuera de su operación.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts187-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-closings');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 187: cierre de cuentas con saldo en un paso', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const withdrawals = await import('../src/modules/accounts/account-withdrawal.service.js');
  const transfers = await import('../src/modules/accounts/account-transfer.service.js');
  const closings = await import('../src/modules/accounts/account-closing.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const cashRepository = await import('../src/modules/cash/cash.repository.js');
  const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const fixtures: Fixture[] = [];
  const users: string[] = [];
  const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL ?? process.env.DATABASE_URL;
  t.after(async () => {
    try {
      await purgeAsOwner(pool, fixtures.map(f => f.tenantId), [...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]);
    } finally { await closeRegulatoryPool(); await pool.end(); }
  });

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {},
    access: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] } = {}) =>
    fakeRequest(f, actor, { role: access.role ?? 'OWNER', permissions: access.permissions ?? ['*'], body, params }) as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || String(error.message).includes(code), true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `CIE ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    } finally { client.release(); }
    await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
      status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC } });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: ownerUrl });
    await grantPlatformEligibility(f.tenantId, ownerUrl);
    await sql(f, `WITH parent AS (SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code='29'),
        created AS (INSERT INTO accounting_chart_of_accounts(tenant_id,parent_id,code,name,account_type,normal_balance,allows_posting,created_by)
          SELECT $1,parent.id,'2920','Depósitos de clientes a la vista','LIABILITY','CREDIT',true,$2 FROM parent RETURNING id)
      INSERT INTO accounting_account_roles(tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
        SELECT $1,NULL,'CUSTOMER_DEPOSITS_LIABILITY','DOP',id,'Pasivo de depósitos de prueba',$2 FROM created`, [f.tenantId, f.ownerId]);
    return f;
  }
  async function member(f: Fixture, label: string) {
    const id = randomUUID();
    users.push(id);
    await pool.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,'x')`,
      [id, label, `${label}-${id.slice(0, 8)}`, `${id}@example.test`]);
    await sql(f, `INSERT INTO memberships(tenant_id,user_id,role,role_id)
      SELECT $1,$2,'ADMIN',id FROM roles WHERE tenant_id=$1 ORDER BY is_owner DESC LIMIT 1`, [f.tenantId, id]);
    await call(f, () => identity.submitDeclaration(req(f, id, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
    return id;
  }
  async function customer(f: Fixture) {
    const id = randomUUID();
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}2`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Clara','Cierre','8095550187',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, document]);
    return id;
  }
  const today = async (f: Fixture) =>
    (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const FUND: Array<[string, number]> = [['2000.00', 20], ['1000.00', 10], ['500.00', 10], ['100.00', 30], ['50.00', 10], ['10.00', 20]];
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
  const lines = (f: Fixture, items: Array<[string, number]>) => items.map(([face, quantity]) => note(f, face, quantity));

  const f = await fixture('principal');
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'cajero');
  await call(f, () => identity.submitDeclaration(req(f, f.ownerId, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  await openSession(f, teller);
  const product = async (code: string, version: Record<string, unknown> = {}) =>
    await call(f, () => accounts.createProduct(req(f, f.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, ...version } }))) as any;
  const minimum = await product('AHO-MIN', { minBalance: '500.00', transfersEnabled: true });
  const controlled = await product('AHO-DC', { minBalance: '500.00', dualControlThreshold: '5000.00',
    transfersEnabled: true, transferApprovalThreshold: '5000.00' });
  async function activeAccount(productId: string, clientId?: string) {
    const holder = clientId ?? await customer(f);
    const requested = (await call(f, () => accounts.requestAccount(req(f, manager,
      { productId, clientId: holder, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(f, () => accounts.approveAccount(req(f, approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    return { id: active.id as string, clientId: holder, number: active.accountNumber as string };
  }
  async function fund(account: { id: string; clientId: string }, amount: string, received: Array<[string, number]>) {
    await call(f, () => deposits.createDeposit(req(f, teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: lines(f, received) }, { accountId: account.id })));
  }
  const version = async (accountId: string) =>
    (await sql(f, 'SELECT version FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [f.tenantId, accountId])).rows[0].version as number;
  const status = async (accountId: string) =>
    (await sql(f, 'SELECT status FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [f.tenantId, accountId])).rows[0].status as string;
  const balance = async (accountId: string) =>
    (await call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId })))) as any;
  async function closing(account: { id: string; clientId: string }, extra: Record<string, unknown>, actor = teller,
    access: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] } = {}) {
    const body = { version: await version(account.id), method: 'CASH', holderClientId: account.clientId,
      reason: 'El titular pide cerrar la cuenta', idempotencyKey: randomUUID(), ...extra };
    return call(f, () => closings.createClosing(req(f, actor, body, { accountId: account.id }, access))) as Promise<any>;
  }

  // Reporte consolidado de movimientos (2026-11-10): la entrega de un cierre se marca como tal.
  const movementsReport = await import('../src/modules/accounts/account-movements-report.service.js');
  async function reported(accountId: string) {
    const row = (await sql(f, `SELECT account_number, (now() AT TIME ZONE o.timezone)::date::text AS today FROM customer_accounts a
      JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2`, [f.tenantId, accountId])).rows[0];
    const request = Object.assign(req(f, teller, {}, {}, { permissions: ['accounts.view'], role: 'CUSTOM' }),
      { query: { from: row.today, to: row.today, account: row.account_number } }) as Request;
    return (await call(f, () => movementsReport.accountMovementsDetail(request))).items;
  }

  await t.test('01 la cuenta con saldo mínimo no se vacía con un retiro ordinario, pero sí se cierra en un paso', async () => {
    const account = await activeAccount(minimum.id);
    await fund(account, '2000.00', [['2000.00', 1]]);
    assert.equal((await balance(account.id)).availableBalance, '1500.00', 'el mínimo se exige fuera del cierre');
    await rejects(call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: account.clientId, amount: '2000.00',
      idempotencyKey: randomUUID(), deliveredLines: lines(f, [['2000.00', 1]]) }, { accountId: account.id }))), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    const context = await call(f, () => closings.closingContext(req(f, teller, {}, { accountId: account.id }))) as any;
    assert.deepEqual([context.expectedAmount, context.minimumBalance, context.cash.requiresApproval, context.blockers.length],
      ['2000.00', '500.00', false, 0]);
    const result = await closing(account, { expectedAmount: '2000.00', deliveredLines: lines(f, [['1000.00', 2]]) });
    assert.deepEqual([result.replayed, result.status, result.method, result.amount], [false, 'COMPLETED', 'CASH', '2000.00']);
    assert.equal(await status(account.id), 'CLOSED');
    assert.equal((await balance(account.id)).ledgerBalance, '0.00');
    const w = (await sql(f, `SELECT status, amount::text, cash_sequence_code FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2`,
      [f.tenantId, result.withdrawalId])).rows[0];
    assert.equal(w.status, 'EXECUTED');
    assert.equal(w.amount, '2000.00');
    assert.match(w.cash_sequence_code, /^EG-\d{6}$/);
    const audits = (await sql(f, `SELECT action FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2 ORDER BY created_at`,
      [f.tenantId, account.id])).rows.map((row: any) => row.action);
    for (const action of ['ACCOUNT_WITHDRAWAL_EXECUTED', 'ACCOUNT_CLOSED', 'ACCOUNT_CLOSING_COMPLETED']) assert.ok(audits.includes(action), action);
    const items = await reported(account.id);
    assert.deepEqual(items.map((item: any) => [item.kind, item.closing, item.concept]), [
      ['DEPOSIT', false, 'Depósito en efectivo'], ['WITHDRAWAL', true, 'Retiro en efectivo · cierre de cuenta']]);
    // El mínimo vuelve a exigirse fuera de su operación: sin cierres abiertos.
    assert.equal((await sql(f, `SELECT count(*)::int AS n FROM customer_account_closings WHERE tenant_id=$1 AND status IN ('PROCESSING','PENDING')`,
      [f.tenantId])).rows[0].n, 0);
  });

  await t.test('02 replay con la misma clave; otro contenido con la misma clave es un conflicto', async () => {
    const account = await activeAccount(minimum.id);
    await fund(account, '1000.00', [['1000.00', 1]]);
    const body = { version: await version(account.id), method: 'CASH', holderClientId: account.clientId, expectedAmount: '1000.00',
      reason: 'Cierre a pedido del titular', idempotencyKey: randomUUID(), deliveredLines: lines(f, [['1000.00', 1]]) };
    const first = await call(f, () => closings.createClosing(req(f, teller, body, { accountId: account.id }))) as any;
    const again = await call(f, () => closings.createClosing(req(f, teller, body, { accountId: account.id }))) as any;
    assert.deepEqual([again.replayed, again.id], [true, first.id]);
    await rejects(call(f, () => closings.createClosing(req(f, teller, { ...body, reason: 'Otro motivo distinto' }, { accountId: account.id }))),
      'IDEMPOTENCY_CONFLICT', 409);
  });

  await t.test('03 saldo distinto del revisado, retención activa o sin permiso: no se escribe nada', async () => {
    const account = await activeAccount(minimum.id);
    await fund(account, '1500.00', [['1000.00', 1], ['500.00', 1]]);
    const before = (await sql(f, 'SELECT count(*)::int AS n FROM customer_account_closings WHERE tenant_id=$1', [f.tenantId])).rows[0].n;
    await rejects(closing(account, { expectedAmount: '1000.00', deliveredLines: lines(f, [['1000.00', 1]]) }), 'ACCOUNT_CLOSING_BALANCE_CHANGED', 409);
    await rejects(closing(account, { expectedAmount: '1500.00', deliveredLines: lines(f, [['1000.00', 1], ['500.00', 1]]) }, teller,
      { role: 'CUSTOM', permissions: ['accounts.manage', 'accounts.view'] }), 'ACCOUNT_CLOSING_CASH_FORBIDDEN', 403);
    const hold = await call(f, () => ledger.placeHold(req(f, manager, { amount: '10.00', reason: 'Orden de autoridad',
      idempotencyKey: randomUUID() }, { accountId: account.id }))) as any;
    await rejects(closing(account, { expectedAmount: '1500.00', deliveredLines: lines(f, [['1000.00', 1], ['500.00', 1]]) }),
      'ACCOUNT_CLOSE_HOLDS_ACTIVE', 409);
    assert.equal((await sql(f, 'SELECT count(*)::int AS n FROM customer_account_closings WHERE tenant_id=$1', [f.tenantId])).rows[0].n, before);
    assert.equal(await status(account.id), 'ACTIVE');
    assert.equal((await balance(account.id)).ledgerBalance, '1500.00');
    assert.ok(hold.id);
  });

  await t.test('04 una cuenta en cero se cierra sin entrega; otra empresa no ve la cuenta', async () => {
    const account = await activeAccount(minimum.id);
    const result = await closing(account, { expectedAmount: '0.00' });
    assert.deepEqual([result.status, result.method, result.amount], ['COMPLETED', 'NONE', '0.00']);
    assert.equal(await status(account.id), 'CLOSED');
    const g = await fixture('otra');
    await rejects(call(g, () => closings.closingContext(req(g, g.ownerId, {}, { accountId: account.id }))), 'ACCOUNT_NOT_FOUND', 404);
  });

  await t.test('05 transferencia a otra cuenta del titular y cierre en la misma operación', async () => {
    const origin = await activeAccount(minimum.id);
    const destination = await activeAccount(minimum.id, origin.clientId);
    const stranger = await activeAccount(minimum.id);
    await fund(origin, '3000.00', [['2000.00', 1], ['1000.00', 1]]);
    const context = await call(f, () => closings.closingContext(req(f, teller, {}, { accountId: origin.id }))) as any;
    assert.deepEqual(context.transfer.destinations.map((d: any) => d.id), [destination.id], 'solo cuentas del mismo titular');
    await rejects(closing(origin, { method: 'TRANSFER', destinationAccountId: stranger.id, expectedAmount: '3000.00' }),
      'ACCOUNT_CLOSING_DESTINATION_NOT_HOLDER', 422);
    const result = await closing(origin, { method: 'TRANSFER', destinationAccountId: destination.id, expectedAmount: '3000.00' });
    assert.deepEqual([result.status, result.transferStatus], ['COMPLETED', 'EXECUTED']);
    assert.equal(await status(origin.id), 'CLOSED');
    assert.equal((await balance(destination.id)).ledgerBalance, '3000.00');
    const items = await reported(origin.id);
    assert.deepEqual(items.map((item: any) => [item.kind, item.closing]), [['DEPOSIT', false], ['TRANSFER_OUT', true]]);
    assert.deepEqual((await reported(destination.id)).map((item: any) => [item.kind, item.closing]), [['TRANSFER_IN', false]]);
  });

  await t.test('06 con doble control: solicitud reservada, aprobación de otra persona y entrega con cierre', async () => {
    const account = await activeAccount(controlled.id);
    for (let i = 0; i < 2; i += 1) await fund(account, '4000.00', [['2000.00', 2]]);
    const pending = await closing(account, { expectedAmount: '8000.00' }, manager);
    assert.deepEqual([pending.status, pending.stage, pending.withdrawalStatus, pending.requiresApproval],
      ['PENDING', 'AWAITING_APPROVAL', 'PENDING_APPROVAL', true]);
    const snapshot = await balance(account.id);
    assert.deepEqual([snapshot.ledgerBalance, snapshot.heldBalance, snapshot.availableBalance], ['8000.00', '8000.00', '0.00']);
    await rejects(call(f, () => withdrawals.createWithdrawal(req(f, teller, { holderClientId: account.clientId, amount: '10.00',
      idempotencyKey: randomUUID(), deliveredLines: lines(f, [['10.00', 1]]) }, { accountId: account.id }))), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    await rejects(closing(account, { expectedAmount: '8000.00' }, manager), 'ACCOUNT_CLOSING_ALREADY_OPEN', 409);
    await rejects(call(f, () => closings.completeClosing(req(f, teller, { version: pending.version, idempotencyKey: randomUUID(),
      deliveredLines: lines(f, [['2000.00', 4]]) }, { closingId: pending.id }))), 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID');
    const w = (await sql(f, 'SELECT version FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.withdrawalId])).rows[0];
    await call(f, () => withdrawals.approveWithdrawal(req(f, approver, { version: w.version }, { withdrawalId: pending.withdrawalId })));
    const ready = await call(f, () => closings.closingDetail(req(f, teller, {}, { closingId: pending.id }))) as any;
    assert.equal(ready.stage, 'READY_TO_DELIVER');
    await rejects(call(f, () => closings.completeClosing(req(f, approver, { version: ready.version, idempotencyKey: randomUUID(),
      deliveredLines: lines(f, [['2000.00', 4]]) }, { closingId: pending.id }))), 'ACCOUNT_WITHDRAWAL_APPROVER_CANNOT_EXECUTE', 403);
    const done = await call(f, () => closings.completeClosing(req(f, teller, { version: ready.version, idempotencyKey: randomUUID(),
      deliveredLines: lines(f, [['2000.00', 4]]) }, { closingId: pending.id }))) as any;
    assert.deepEqual([done.status, done.withdrawalStatus], ['COMPLETED', 'EXECUTED']);
    assert.equal(await status(account.id), 'CLOSED');
  });

  await t.test('07 transferencia con doble control: aprobarla mueve todo el saldo; completar cierra', async () => {
    const origin = await activeAccount(controlled.id);
    const destination = await activeAccount(controlled.id, origin.clientId);
    for (let i = 0; i < 2; i += 1) await fund(origin, '4000.00', [['2000.00', 2]]);
    const pending = await closing(origin, { method: 'TRANSFER', destinationAccountId: destination.id, expectedAmount: '8000.00' }, manager);
    assert.deepEqual([pending.status, pending.transferStatus], ['PENDING', 'PENDING']);
    const row = (await sql(f, 'SELECT id, version FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.transferId])).rows[0];
    await call(f, () => transfers.approveTransfer(req(f, approver, { version: row.version, reason: 'Verificada' }, { transferId: row.id })));
    assert.equal((await balance(origin.id)).ledgerBalance, '0.00', 'la aprobación bajó del mínimo por ser el cierre');
    const ready = await call(f, () => closings.closingDetail(req(f, teller, {}, { closingId: pending.id }))) as any;
    assert.equal(ready.stage, 'READY_TO_CLOSE');
    const done = await call(f, () => closings.completeClosing(req(f, manager, { version: ready.version, idempotencyKey: randomUUID() },
      { closingId: pending.id }))) as any;
    assert.equal(done.status, 'COMPLETED');
    assert.equal(await status(origin.id), 'CLOSED');
  });

  await t.test('08 solicitud rechazada: el mínimo vuelve a exigirse y el cierre se cancela o se reemplaza', async () => {
    const account = await activeAccount(controlled.id);
    for (let i = 0; i < 2; i += 1) await fund(account, '4000.00', [['2000.00', 2]]);
    const pending = await closing(account, { expectedAmount: '8000.00' }, manager);
    const w = (await sql(f, 'SELECT version FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.withdrawalId])).rows[0];
    await call(f, () => withdrawals.rejectWithdrawal(req(f, approver, { version: w.version, reason: 'Falta documento' },
      { withdrawalId: pending.withdrawalId })));
    assert.equal((await balance(account.id)).availableBalance, '7500.00', 'sin reserva vigente, el mínimo vuelve');
    const ended = await call(f, () => closings.closingDetail(req(f, teller, {}, { closingId: pending.id }))) as any;
    assert.deepEqual([ended.stage, ended.capabilities.canCancel], ['DELIVERY_ENDED', true]);
    const replaced = await closing(account, { expectedAmount: '8000.00' }, manager);
    assert.equal(replaced.status, 'PENDING');
    const old = await call(f, () => closings.closingDetail(req(f, teller, {}, { closingId: pending.id }))) as any;
    assert.equal(old.status, 'CANCELLED');
  });

  await t.test('09 entregado por la bandeja y cerrado por la vía ordinaria: el cierre pendiente se completa', async () => {
    const account = await activeAccount(controlled.id);
    for (let i = 0; i < 2; i += 1) await fund(account, '4000.00', [['2000.00', 2]]);
    const pending = await closing(account, { expectedAmount: '8000.00' }, manager);
    let w = (await sql(f, 'SELECT version FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.withdrawalId])).rows[0];
    await call(f, () => withdrawals.approveWithdrawal(req(f, approver, { version: w.version }, { withdrawalId: pending.withdrawalId })));
    w = (await sql(f, 'SELECT version FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.withdrawalId])).rows[0];
    await call(f, () => withdrawals.executeWithdrawal(req(f, teller, { version: w.version, idempotencyKey: randomUUID(),
      deliveredLines: lines(f, [['2000.00', 4]]) }, { withdrawalId: pending.withdrawalId })));
    const current = await version(account.id);
    await call(f, () => accounts.closeAccount(req(f, manager, { version: current, reason: 'Cierre ordinario' },
      { accountId: account.id })));
    const done = await call(f, () => closings.closingDetail(req(f, teller, {}, { closingId: pending.id }))) as any;
    assert.equal(done.status, 'COMPLETED');
  });

  await t.test('10 la base no deja un cierre a medias ni una reserva parcial con el mínimo suspendido', async () => {
    const account = await activeAccount(minimum.id);
    await fund(account, '2000.00', [['2000.00', 1]]);
    const insert = (client: any) => client.query(`INSERT INTO customer_account_closings(id,tenant_id,account_id,branch_id,currency,method,amount,
        requires_approval,status,reason,idempotency_key,request_fingerprint,requested_by)
      VALUES(gen_random_uuid(),$1,$2,$3,'DOP','CASH',2000,true,'PROCESSING','Prueba de guarda',gen_random_uuid(),repeat('a',64),$4)
      RETURNING id`, [f.tenantId, account.id, f.branchId, f.ownerId]);
    // Un cierre que llega al COMMIT en curso se rechaza: su efecto sobre el mínimo no sobrevive.
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => { await insert(client); })), 'ACCOUNT_CLOSING_INCOMPLETE');
    // Pendiente con una reserva por menos de todo el saldo: rechazado al COMMIT.
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => {
      const id = (await insert(client)).rows[0].id;
      const hold = await ledger.reserveFunds(client, { tenantId: f.tenantId, accountId: account.id, amount: '1900.00', currency: 'DOP',
        actorId: f.ownerId, reason: 'Reserva parcial', sourceModule: 'accounts', sourceType: 'test_partial_reserve',
        sourceId: randomUUID(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), idempotencyKey: randomUUID() });
      await client.query(`UPDATE customer_account_closings SET status='PENDING', hold_id=$3, withdrawal_id=NULL, transfer_id=NULL,
          version=version+1 WHERE tenant_id=$1 AND id=$2`, [f.tenantId, id, hold.id]);
    })), 'ACCOUNT_CLOSING_INCOMPLETE');
    // Ni borrar ni insertar otro estado.
    await rejects(sql(f, `INSERT INTO customer_account_closings(id,tenant_id,account_id,branch_id,currency,method,amount,
        requires_approval,status,reason,idempotency_key,request_fingerprint,requested_by,completed_by,completed_at)
      VALUES(gen_random_uuid(),$1,$2,$3,'DOP','NONE',0,false,'COMPLETED','Atajo',gen_random_uuid(),repeat('a',64),$4,$4,now())`,
    [f.tenantId, account.id, f.branchId, f.ownerId]), 'ACCOUNT_CLOSING_TRANSITION_INVALID');
    const closed = (await sql(f, `SELECT id FROM customer_account_closings WHERE tenant_id=$1 AND status='COMPLETED' LIMIT 1`, [f.tenantId])).rows[0];
    // Con runtime-privileges el rol de la aplicación no tiene DELETE (42501); sin ellos, la guarda lo rechaza igual.
    await assert.rejects(sql(f, 'DELETE FROM customer_account_closings WHERE tenant_id=$1 AND id=$2', [f.tenantId, closed.id]),
      (error: { code?: string; message?: string }) => error.code === '42501' || String(error.message).includes('ACCOUNT_CLOSING_IMMUTABLE'));
    await rejects(sql(f, 'UPDATE customer_account_closings SET amount=1, version=version+1 WHERE tenant_id=$1 AND id=$2', [f.tenantId, closed.id]),
      'ACCOUNT_CLOSING_IMMUTABLE');
    assert.equal((await balance(account.id)).availableBalance, '1500.00');
  });

  await t.test('11 dos cierres simultáneos de la misma cuenta: uno cierra, el otro no entrega nada', async () => {
    const account = await activeAccount(minimum.id);
    await fund(account, '1000.00', [['1000.00', 1]]);
    const v = await version(account.id);
    const attempt = () => call(f, () => closings.createClosing(req(f, teller, { version: v, method: 'CASH', holderClientId: account.clientId,
      expectedAmount: '1000.00', reason: 'Cierre simultáneo', idempotencyKey: randomUUID(), deliveredLines: lines(f, [['1000.00', 1]]) },
    { accountId: account.id })));
    const results = await Promise.allSettled([attempt(), attempt()]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, JSON.stringify(results.map(r => r.status === 'rejected' ? String((r.reason as any).code ?? r.reason) : 'ok')));
    assert.equal(await status(account.id), 'CLOSED');
    const executed = (await sql(f, `SELECT count(*)::int AS n FROM customer_account_withdrawals WHERE tenant_id=$1 AND account_id=$2`,
      [f.tenantId, account.id])).rows[0].n;
    assert.equal(executed, 1, 'una sola entrega de efectivo');
  });
  await t.test('12 licencia: downgrade y expiración total conservan devolución, reservas, cierre e historia sin actividad nueva', async () => {
    const {devSimulation,clearSimulation}=await import('../src/modules/subscriptions/dev-subscription.service.js');
    const {getEffectiveEntitlements}=await import('../src/modules/subscriptions/effective-entitlements.service.js');
    const {accountExitRequestAllowed}=await import('../src/modules/accounts/account-license.js');
    const {requireWritableSubscription}=await import('../src/modules/subscriptions/subscription.middleware.js');
    const account=await activeAccount(minimum.id);
    await fund(account,'1000.00',[['1000.00',1]]);
    const hold=await call(f,()=>ledger.placeHold(req(f,manager,{amount:'10.00',reason:'Reserva anterior a expiración',idempotencyKey:randomUUID()},{accountId:account.id}))) as any;
    const sim=devSimulation(f.tenantId)!;sim.plan='ESSENTIAL';
    const view=await call(f,()=>accounts.accountDetail(req(f,manager,{}, {accountId:account.id}))) as any;
    assert.equal(view.licenseMode,'EXIT');assert.equal(view.capabilities.canDeposit,false);assert.equal(view.capabilities.canWithdraw,true);
    await rejects(fund(account,'1000.00',[['1000.00',1]]),'ACCOUNTS_MODULE_UNAVAILABLE',403);
    clearSimulation(f.tenantId);
    await sql(f,"UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ENTERPRISE'),status='ACTIVE',trial_ends_at=NULL,current_period_ends_at=now()-interval '1 day' WHERE tenant_id=$1",[f.tenantId]);
    const e=await call(f,()=>withTenant(f.tenantId,c=>getEffectiveEntitlements(c,f.tenantId)));
    assert.equal(e.canWrite,false,'el período ya venció realmente, sin simular vigencia');
    const check=async(path:string)=>{
      const request=Object.assign(req(f,manager),{method:'POST',path});let passed=false,code=0;
      const res={locals:{},status:(value:number)=>{code=value;return res;},json:()=>res};
      await call(f,()=>requireWritableSubscription(request,res as any,error=>{if(error)throw error;passed=true;}));return {passed,code};
    };
    assert.equal((await check(`/accounts/${account.id}/closings`)).passed,true);
    for(const path of ['/accounts',`/accounts/${account.id}/deposits`,`/accounts/${account.id}/transfers`])assert.deepEqual(await check(path),{passed:false,code:402});
    assert.equal(await call(f,()=>withTenant(f.tenantId,c=>accountExitRequestAllowed(c,f.tenantId,{method:'POST',path:`/accounts/${randomUUID()}/closings`,body:{}} as Request))),false,'ni recurso inexistente ni IDOR habilitan excepción');
    await rejects(activeAccount(minimum.id),'ACCOUNTS_MODULE_UNAVAILABLE',403);
    await rejects(fund(account,'1000.00',[['1000.00',1]]),'ACCOUNTS_MODULE_UNAVAILABLE',403);
    await call(f,()=>ledger.releaseHold(req(f,approver,{version:hold.version,reason:'Liberar reserva para devolver fondos'},{accountId:account.id,holdId:hold.id})));
    const before=(await balance(account.id)).ledgerBalance;assert.equal(before,'1000.00');
    const result=await closing(account,{expectedAmount:'1000.00',deliveredLines:lines(f,[['1000.00',1]])});
    assert.equal(result.status,'COMPLETED');assert.equal(await status(account.id),'CLOSED');assert.equal((await balance(account.id)).ledgerBalance,'0.00');
    const movements=(await sql(f,'SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2',[f.tenantId,account.id])).rows[0].n;
    assert.equal(movements,2,'depósito previo y devolución final, sin cobros nuevos');
    const other=await fixture('sin acceso a fondos ajenos');
    assert.equal(await call(other,()=>withTenant(other.tenantId,c=>accountExitRequestAllowed(c,other.tenantId,{method:'POST',path:`/accounts/${account.id}/closings`,body:{tenantId:f.tenantId}} as Request))),false);
  });

});
