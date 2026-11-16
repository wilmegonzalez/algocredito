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
 * Cuentas de Clientes fase 2E (169) sobre PostgreSQL desechable: transferencias
 * internas entre cuentas con fondos reales (depósitos por Caja), un hecho
 * contable de pasivo a pasivo, dos movimientos que lo comparten, aprobación
 * con reserva, reversos con el asiento inverso, concurrencia, idempotencia,
 * fallos inducidos con ROLLBACK total, estados de cuenta, conciliación y
 * guardas de la base contra escrituras directas. Ninguna prueba toca la base
 * persistente.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts169-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-transfers');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL 169: transferencias internas entre cuentas de clientes', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch, note } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const deposits = await import('../src/modules/accounts/account-deposit.service.js');
  const transfers = await import('../src/modules/accounts/account-transfer.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const statements = await import('../src/modules/accounts/account-statement.service.js');
  const dashboard = await import('../src/modules/accounts/account-dashboard.service.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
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
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {},
    access: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] } = {}) =>
    fakeRequest(f, actor, { role: access.role ?? 'OWNER', permissions: access.permissions ?? ['*'], body, params }) as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code || String(error.message).includes(code), true,
        `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string, authorize = true) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `TRF ${label}` });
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
  async function customer(f: Fixture, branchId = f.branchId) {
    const id = randomUUID();
    const document = `0${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}2`;
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,document_type,document_number)
      VALUES ($1,$2,'Teresa','Transferente','8095550169',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,'CEDULA',$6)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, branchId, document]);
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
  const FUND: Array<[string, number]> = [['2000.00', 40], ['1000.00', 20], ['500.00', 20], ['100.00', 30]];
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

  // Empresa principal: aprobadores, cajero, pasivo configurado y productos.
  const f = await fixture('principal');
  await liabilityRole(f);
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'cajero');
  const clerk = await member(f, 'operador'), reviewer = await member(f, 'revisor');
  for (const actor of [f.ownerId, approver, manager, teller, clerk, reviewer]) await declare(f, actor);
  const product = async (target: Fixture, code: string, version: Record<string, unknown> = {}) =>
    await call(target, () => accounts.createProduct(req(target, target.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false, ...version } }))) as any;
  const plain = await product(f, 'AHO-TR', { transfersEnabled: true });
  const controlled = await product(f, 'AHO-TRC', { transfersEnabled: true, transferApprovalThreshold: '5000.00',
    maxTransferPerOperation: '50000.00', maxTransferPerDay: '60000.00' });
  const closedProduct = await product(f, 'AHO-NT');
  const daily = await product(f, 'AHO-TRD', { transfersEnabled: true, maxTransferPerDay: '1000.00' });
  async function activeAccount(target = f, prod = plain.id, clientId?: string) {
    const holder = clientId ?? await customer(target);
    const requested = (await call(target, () => accounts.requestAccount(req(target, manager,
      { productId: prod, clientId: holder, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(target, () => accounts.approveAccount(req(target, approver,
      { version: requested.version, reason: 'Aprobada' }, { accountId: requested.id }))) as any;
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id as string, clientId: holder, number: active.accountNumber as string };
  }
  async function fund(account: { id: string; clientId: string }, amount: string, received: Array<[string, number]>, target = f) {
    return call(target, () => deposits.createDeposit(req(target, teller, { depositorClientId: account.clientId, amount,
      idempotencyKey: randomUUID(), receivedLines: received.map(([face, quantity]) => note(target, face, quantity)) },
    { accountId: account.id }))) as Promise<any>;
  }
  const body = (origin: { clientId: string }, destinationId: string, amount: string, extra: Record<string, unknown> = {}) => ({
    holderClientId: origin.clientId, destinationAccountId: destinationId, amount, concept: 'Pago entre cuentas', idempotencyKey: randomUUID(), ...extra
  });
  const transfer = (originId: string, payload: Record<string, unknown>, actor = clerk, target = f,
    access: { role?: 'OWNER' | 'CUSTOM'; permissions?: string[] } = {}) =>
    call(target, () => transfers.createTransfer(req(target, actor, payload, { accountId: originId }, access))) as Promise<any>;
  const approve = (row: any, actor = approver, target = f) =>
    call(target, () => transfers.approveTransfer(req(target, actor, { version: row.version, reason: 'Verificada' },
      { transferId: row.id }))) as Promise<any>;
  const requestReversal = (transferId: string, actor = clerk, key = randomUUID()) =>
    call(f, () => transfers.requestTransferReversal(req(f, actor, { reason: 'Transferencia por error del operador',
      evidence: 'Solicitud firmada del titular y verificación del error', idempotencyKey: key }, { transferId }))) as Promise<any>;
  const approveReversal = (row: any, actor = reviewer) =>
    call(f, () => transfers.approveTransferReversal(req(f, actor, { version: row.version, reason: 'Procede' },
      { reversalId: row.id }))) as Promise<any>;
  const balance = async (accountId: string, target = f) =>
    await call(target, () => ledger.accountBalance(req(target, target.ownerId, {}, { accountId }))) as any;
  const counts = async (target = f) => (await sql(target, `SELECT
      (SELECT count(*)::int FROM customer_account_transfers WHERE tenant_id=$1) AS transfers,
      (SELECT count(*)::int FROM customer_account_transfers WHERE tenant_id=$1 AND status='EXECUTED') AS executed,
      (SELECT count(*)::int FROM customer_account_movements WHERE tenant_id=$1 AND movement_type IN ('TRANSFER_IN','TRANSFER_OUT')) AS movements,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_TRANSFER') AS events,
      (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1 AND operation_type='CUSTOMER_ACCOUNT_TRANSFER') AS entries,
      (SELECT count(*)::int FROM customer_account_transfer_vouchers WHERE tenant_id=$1) AS vouchers,
      (SELECT count(*)::int FROM customer_account_holds WHERE tenant_id=$1 AND source_type LIKE 'customer_account_transfer%') AS holds,
      (SELECT count(*)::int FROM commercial_numbering_issues WHERE tenant_id=$1 AND module='ACCOUNT_VOUCHER') AS numbers,
      (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) AS cash,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNT_TRANSFER_%') AS audits`, [target.tenantId])).rows[0];
  async function induce(table: string, condition: string, run: () => Promise<void>) {
    await pool.query(`CREATE OR REPLACE FUNCTION zz_test_fail_169() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF ${condition} THEN RAISE EXCEPTION 'TEST_INDUCED_FAILURE_169'; END IF; RETURN NEW; END $$`);
    await pool.query(`CREATE TRIGGER zz_test_fail_169 BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION zz_test_fail_169()`);
    try { await run(); } finally { await pool.query(`DROP TRIGGER zz_test_fail_169 ON ${table}`); }
  }
  /** Solo en la base desechable: adelanta el vencimiento de una solicitud y su reserva. */
  async function age(table: 'customer_account_transfers' | 'customer_account_transfer_reversals', id: string) {
    const guard = table === 'customer_account_transfers' ? 'customer_account_transfer_guard_169' : 'customer_account_transfer_reversal_guard_169';
    await withBranch(f, () => withTenant(f.tenantId, async client => {
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds DISABLE TRIGGER customer_account_hold_history_162');
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${table === 'customer_account_transfers' ? 'customer_account_transfer_event_169' : 'customer_account_transfer_reversal_event_169'}`);
      await client.query(`UPDATE customer_account_holds h SET created_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        FROM ${table} x WHERE x.tenant_id=$1 AND x.id=$2 AND h.tenant_id=x.tenant_id AND h.id=x.hold_id`, [f.tenantId, id]);
      await client.query(`UPDATE ${table} SET requested_at=now()-interval '2 hours', expires_at=now()-interval '1 minute'
        WHERE tenant_id=$1 AND id=$2`, [f.tenantId, id]);
      await client.query('SET CONSTRAINTS ALL IMMEDIATE');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_update_guard_162');
      await client.query('ALTER TABLE customer_account_holds ENABLE TRIGGER customer_account_hold_history_162');
      await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${guard}`);
      await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${table === 'customer_account_transfers' ? 'customer_account_transfer_event_169' : 'customer_account_transfer_reversal_event_169'}`);
    }));
  }
  const liabilityTotals = async (target = f) => (await sql(target, `SELECT
      coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END),0)::numeric(20,2)::text AS gl,
      (SELECT ledger::text FROM customer_account_subledger_totals_162($1) WHERE currency='DOP') AS sub
    FROM accounting_journal_lines l JOIN accounting_journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
    WHERE l.tenant_id=$1 AND e.entry_kind='POSTING' AND l.account_id IN (SELECT account_id FROM accounting_account_roles
      WHERE tenant_id=$1 AND role_code='CUSTOMER_DEPOSITS_LIABILITY')`, [target.tenantId])).rows[0] as { gl: string; sub: string };
  const reconcile = async (target = f) => {
    const result = await call(target, () => ledger.ledgerReconciliation(req(target, target.ownerId))) as any;
    assert.equal(result.unlinkedTransfers, 0);
    assert.equal(result.status, 'RECONCILED', JSON.stringify(result.generalLedger.lines));
  };

  await openSession(f, teller);
  const day = await today(f);
  const ana = await activeAccount();
  const anaSecond = await activeAccount(f, plain.id, ana.clientId);
  const beto = await activeAccount();
  await fund(ana, '10000.00', [['2000.00', 5]]);

  await t.test('01 mismo cliente: un hecho de pasivo a pasivo, dos movimientos, comprobante y auditoría', async () => {
    const before = await counts();
    const liabilityBefore = await liabilityTotals();
    const result = await transfer(ana.id, body(ana, anaSecond.id, '1500.00'));
    assert.equal(result.replayed, false);
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.requiresApproval, false);
    assert.match(result.voucherNumber, /^MOV-/);
    const after = await counts();
    assert.equal(after.executed - before.executed, 1);
    assert.equal(after.movements - before.movements, 2);
    assert.equal(after.events - before.events, 1);
    assert.equal(after.entries - before.entries, 1);
    assert.equal(after.vouchers - before.vouchers, 1);
    assert.equal(after.cash, before.cash, 'una transferencia no toca Caja');
    assert.equal((await balance(ana.id)).ledgerBalance, '8500.00');
    assert.equal((await balance(anaSecond.id)).ledgerBalance, '1500.00');
    // Un solo hecho respalda el débito y el crédito; el asiento solo mueve el pasivo.
    const pieces = (await sql(f, `SELECT m.account_id, m.movement_type, m.direction, m.accounting_event_id, m.source_type
        FROM customer_account_movements m WHERE m.tenant_id=$1 AND m.id IN ($2,$3) ORDER BY m.direction`,
    [f.tenantId, result.creditMovementId, result.debitMovementId])).rows;
    assert.deepEqual(pieces.map(p => [p.account_id, p.movement_type, p.direction]),
      [[anaSecond.id, 'TRANSFER_IN', 'CREDIT'], [ana.id, 'TRANSFER_OUT', 'DEBIT']]);
    assert.equal(pieces[0].accounting_event_id, pieces[1].accounting_event_id);
    assert.equal(pieces[0].accounting_event_id, result.accountingEventId);
    const lines = (await sql(f, `SELECT l.direction, l.amount::text AS amount, r.role_code IS NOT NULL AS liability, l.branch_id
        FROM accounting_journal_lines l LEFT JOIN accounting_account_roles r ON r.tenant_id=l.tenant_id AND r.account_id=l.account_id
          AND r.role_code='CUSTOMER_DEPOSITS_LIABILITY'
       WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.direction`, [f.tenantId, result.journalEntryId])).rows;
    assert.deepEqual(lines.map(l => [l.direction, l.amount, l.liability, l.branch_id]),
      [['CREDIT', '1500.00', true, f.branchId], ['DEBIT', '1500.00', true, f.branchId]]);
    const liabilityAfter = await liabilityTotals();
    assert.equal(liabilityAfter.gl, liabilityBefore.gl, 'el pasivo total no cambia');
    assert.equal(liabilityAfter.sub, liabilityBefore.sub);
    const voucher = await call(f, () => transfers.transferVoucher(req(f, f.ownerId, {}, { transferId: result.id }))) as any;
    assert.equal(voucher.voucherNumber, result.voucherNumber);
    assert.equal(voucher.snapshot.amount, '1500.00');
    assert.equal(voucher.snapshot.origin.accountNumber, ana.number);
    assert.equal(voucher.snapshot.destination.accountNumber, anaSecond.number);
    const audits = (await sql(f, `SELECT action, entity_id FROM audit_logs WHERE tenant_id=$1 AND metadata->>'transferId'=$2
        AND action LIKE 'ACCOUNT_TRANSFER_%' ORDER BY action`, [f.tenantId, result.id])).rows;
    assert.deepEqual(audits.map(a => a.action), ['ACCOUNT_TRANSFER_EXECUTED', 'ACCOUNT_TRANSFER_RECEIVED']);
    await reconcile();
  });

  await t.test('02 clientes distintos, beneficiario enmascarado; destino fuera de la empresa responde 404', async () => {
    const result = await transfer(ana.id, body(ana, beto.id, '500.00'));
    assert.equal(result.status, 'EXECUTED');
    assert.equal((await balance(beto.id)).ledgerBalance, '500.00');
    const voucher = await call(f, () => transfers.transferVoucher(req(f, f.ownerId, {}, { transferId: result.id }))) as any;
    assert.match(voucher.snapshot.destination.holderName, /^T\*+ T\*+$/);
    const lookup = await call(f, () => {
      const value = req(f, clerk, {}, { accountId: ana.id }); value.query = { accountNumber: beto.number } as never;
      return transfers.transferDestination(value);
    }) as any;
    assert.equal(lookup.eligible, true);
    assert.equal(lookup.holderName.includes('Transferente'), false);
    // Otra empresa: su cuenta no existe para esta sesión, ni por número ni por id.
    const other = await fixture('ajena');
    await liabilityRole(other);
    const foreignProduct = await product(other, 'AHO-X', { transfersEnabled: true });
    const foreignHolder = await customer(other);
    const foreign = ((await call(other, () => accounts.requestAccount(req(other, other.ownerId,
      { productId: foreignProduct.id, clientId: foreignHolder, idempotencyKey: randomUUID() }))) as any).body.id) as string;
    await rejects(transfer(ana.id, body(ana, foreign, '10.00')), 'ACCOUNT_NOT_FOUND', 404);
  });

  await t.test('03 fondos insuficientes, destino restringido o suspendido, producto sin transferencias', async () => {
    const before = await counts();
    await rejects(transfer(ana.id, body(ana, beto.id, '999999.00')), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    const restricted = await activeAccount();
    await call(f, () => accounts.restrictAccount(req(f, manager, { restriction: 'NO_CREDITS', reason: 'Embargo de prueba',
      version: 2 }, { accountId: restricted.id })));
    await rejects(transfer(ana.id, body(ana, restricted.id, '10.00')), 'ACCOUNT_TRANSFER_DESTINATION_RESTRICTED', 409);
    const noTransfers = await activeAccount(f, closedProduct.id);
    await rejects(transfer(ana.id, body(ana, noTransfers.id, '10.00')), 'ACCOUNT_TRANSFER_NOT_ENABLED', 409);
    await rejects(transfer(ana.id, body(ana, ana.id, '10.00')), 'ACCOUNT_TRANSFER_SAME_ACCOUNT', 422);
    await rejects(transfer(ana.id, body(beto, anaSecond.id, '10.00')), 'ACCOUNT_TRANSFER_NOT_HOLDER', 422);
    const after = await counts();
    assert.deepEqual({ ...after, audits: 0 }, { ...before, audits: 0 }, 'ningún rechazo deja piezas');
  });

  await t.test('04 concurrencia: 10,000 disponibles y dos transferencias de 7,000 — solo una pasa, sin sobregiro', async () => {
    const origin = await activeAccount(); await fund(origin, '10000.00', [['2000.00', 5]]);
    const destination = await activeAccount();
    const results = await Promise.allSettled([1, 2].map(() => transfer(origin.id, body(origin, destination.id, '7000.00'))));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const failure = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    assert.equal(failure.reason.code, 'ACCOUNT_INSUFFICIENT_FUNDS');
    assert.equal((await balance(origin.id)).ledgerBalance, '3000.00');
    assert.equal((await balance(destination.id)).ledgerBalance, '7000.00');
  });

  await t.test('05 cruzadas A→B y B→A simultáneas: sin interbloqueo ni inconsistencias', async () => {
    const a = await activeAccount(); await fund(a, '5000.00', [['1000.00', 5]]);
    const b = await activeAccount(); await fund(b, '5000.00', [['1000.00', 5]]);
    const results = await Promise.all([
      ...[1, 2, 3].map(() => transfer(a.id, body(a, b.id, '400.00'))),
      ...[1, 2, 3].map(() => transfer(b.id, body(b, a.id, '100.00')))
    ]);
    assert.equal(results.every(r => r.status === 'EXECUTED'), true);
    assert.equal((await balance(a.id)).ledgerBalance, '4100.00');
    assert.equal((await balance(b.id)).ledgerBalance, '5900.00');
    await reconcile();
  });

  await t.test('06 doble clic y reintento tras timeout: una sola transferencia; otra solicitud con la clave es 409', async () => {
    const before = await counts();
    const payload = body(ana, beto.id, '50.00');
    const [first, second] = await Promise.all([transfer(ana.id, payload), transfer(ana.id, payload)]);
    assert.equal(first.id, second.id);
    assert.equal([first.replayed, second.replayed].filter(Boolean).length, 1);
    const retry = await transfer(ana.id, payload);
    assert.equal(retry.replayed, true);
    assert.equal(retry.id, first.id);
    const after = await counts();
    assert.equal(after.executed - before.executed, 1);
    assert.equal(after.movements - before.movements, 2);
    await rejects(transfer(ana.id, { ...payload, amount: '51.00' }), 'IDEMPOTENCY_CONFLICT', 409);
  });

  const big = await activeAccount(f, controlled.id); await fund(big, '20000.00', [['2000.00', 10]]);
  const bigDestination = await activeAccount(f, controlled.id);

  await t.test('07 umbral: solicitud con reserva sin movimientos; aprobación de otra persona ejecuta y consume la reserva', async () => {
    const before = await counts();
    const pending = await transfer(big.id, body(big, bigDestination.id, '6000.00'));
    assert.equal(pending.status, 'PENDING');
    assert.equal(pending.requiresApproval, true);
    assert.equal(pending.approvalThreshold, '5000.00');
    const reserved = await balance(big.id);
    assert.equal(reserved.ledgerBalance, '20000.00');
    assert.equal(reserved.availableBalance, '14000.00');
    const mid = await counts();
    assert.equal(mid.movements, before.movements);
    assert.equal(mid.events, before.events);
    // Quien solicita no aprueba (ni con todos los permisos); tampoco por SQL directo.
    await rejects(approve(pending, clerk), 'ACCOUNT_TRANSFER_SELF_APPROVAL', 403);
    await rejects(sql(f, `UPDATE customer_account_transfers SET status='APPROVED', decided_by=requested_by, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [f.tenantId, pending.id]), 'ACCOUNT_TRANSFER_SELF_APPROVAL');
    const executed = await approve(pending);
    assert.equal(executed.status, 'EXECUTED');
    assert.equal(executed.decidedBy, approver);
    assert.equal(executed.executedBy, approver);
    assert.equal((await balance(big.id)).ledgerBalance, '14000.00');
    assert.equal((await balance(big.id)).availableBalance, '14000.00');
    assert.equal((await balance(bigDestination.id)).ledgerBalance, '6000.00');
    const hold = (await sql(f, 'SELECT status, consumed_movement_id FROM customer_account_holds WHERE tenant_id=$1 AND id=$2',
      [f.tenantId, pending.holdId])).rows[0];
    assert.deepEqual(hold, { status: 'CONSUMED', consumed_movement_id: executed.debitMovementId });
    // Una segunda aprobación (doble clic) no vuelve a ejecutar.
    await rejects(approve(pending), 'ACCOUNT_TRANSFER_TRANSITION_INVALID', 409);
    const events = (await call(f, () => transfers.transferDetail(req(f, f.ownerId, {}, { transferId: pending.id }))) as any).events;
    assert.deepEqual(events.map((e: any) => e.status), ['PENDING', 'APPROVED', 'EXECUTED']);
  });

  await t.test('08 rechazo y cancelación liberan la reserva; vencimiento la vence y bloquea aprobar', async () => {
    const one = await transfer(big.id, body(big, bigDestination.id, '5000.00'));
    const rejected = await call(f, () => transfers.rejectTransfer(req(f, approver, { version: one.version, reason: 'Sin soporte' },
      { transferId: one.id }))) as any;
    assert.equal(rejected.status, 'REJECTED');
    const two = await transfer(big.id, body(big, bigDestination.id, '5000.00'));
    await rejects(call(f, () => transfers.cancelTransfer(req(f, approver, { version: two.version, reason: 'Otra persona' },
      { transferId: two.id }))), 'ACCOUNT_TRANSFER_CANCEL_FORBIDDEN', 403);
    const cancelled = await call(f, () => transfers.cancelTransfer(req(f, clerk, { version: two.version, reason: 'El titular desiste' },
      { transferId: two.id }))) as any;
    assert.equal(cancelled.status, 'CANCELLED');
    const three = await transfer(big.id, body(big, bigDestination.id, '5000.00'));
    await age('customer_account_transfers', three.id);
    await rejects(approve(three), 'ACCOUNT_TRANSFER_EXPIRED', 409);
    const expired = await call(f, () => transfers.transferDetail(req(f, f.ownerId, {}, { transferId: three.id }))) as any;
    assert.equal(expired.status, 'EXPIRED');
    const holds = (await sql(f, 'SELECT id, status FROM customer_account_holds WHERE tenant_id=$1 AND id = ANY($2::uuid[])',
      [f.tenantId, [one.holdId, two.holdId, three.holdId]])).rows;
    const status = (id: string) => holds.find(h => h.id === id)?.status;
    assert.deepEqual([status(one.holdId), status(two.holdId), status(three.holdId)], ['RELEASED', 'RELEASED', 'EXPIRED']);
    assert.equal((await balance(big.id)).availableBalance, '14000.00');
  });

  await t.test('09 límites del producto: por operación y diario (también en la base)', async () => {
    await rejects(transfer(big.id, body(big, bigDestination.id, '50000.01')), 'ACCOUNT_TRANSFER_LIMIT_EXCEEDED', 422);
    const capped = await activeAccount(f, daily.id); await fund(capped, '3000.00', [['1000.00', 3]]);
    const target = await activeAccount(f, daily.id);
    await transfer(capped.id, body(capped, target.id, '700.00'));
    await rejects(transfer(capped.id, body(capped, target.id, '400.00')), 'ACCOUNT_TRANSFER_DAILY_LIMIT_EXCEEDED', 422);
    assert.equal((await balance(capped.id)).ledgerBalance, '2300.00');
  });

  await t.test('10 permisos: ejecutar exige su permiso; consultar no concede transferir', async () => {
    const before = await counts();
    await rejects(transfer(ana.id, body(ana, beto.id, '10.00'), clerk, f,
      { role: 'CUSTOM', permissions: ['accounts.view', 'accounts.transfers.create'] }), 'ACCOUNT_TRANSFER_EXECUTE_FORBIDDEN', 403);
    assert.equal((await counts()).transfers, before.transfers);
  });

  await t.test('11 fallos contables y del subledger: ROLLBACK total, sin números ni piezas', async () => {
    const before = await counts();
    const ledgerBefore = (await balance(ana.id)).ledgerBalance;
    await induce('accounting_journal_entries', `NEW.operation_type = 'CUSTOMER_ACCOUNT_TRANSFER'`, async () => {
      await rejects(transfer(ana.id, body(ana, beto.id, '25.00')), 'TEST_INDUCED_FAILURE_169');
    });
    await induce('customer_account_movements', `NEW.movement_type = 'TRANSFER_IN'`, async () => {
      await rejects(transfer(ana.id, body(ana, beto.id, '25.00')), 'TEST_INDUCED_FAILURE_169');
    });
    await induce('customer_account_transfer_vouchers', 'true', async () => {
      await rejects(transfer(ana.id, body(ana, beto.id, '25.00')), 'TEST_INDUCED_FAILURE_169');
    });
    const after = await counts();
    assert.deepEqual(after, before, 'ningún fallo deja transferencia, hecho, asiento, movimiento, número ni auditoría');
    assert.equal((await balance(ana.id)).ledgerBalance, ledgerBefore);
  });

  await t.test('12 sin pasivo configurado no hay transferencia (nunca UNMAPPED)', async () => {
    const g = await fixture('sin-pasivo');
    const gApprover = await member(g, 'aprobador'), gManager = await member(g, 'gestor');
    for (const actor of [g.ownerId, gApprover, gManager]) await declare(g, actor);
    const gProduct = await product(g, 'AHO-G', { transfersEnabled: true });
    const open = async () => {
      const holder = await customer(g);
      const requested = (await call(g, () => accounts.requestAccount(req(g, gManager, { productId: gProduct.id, clientId: holder,
        idempotencyKey: randomUUID() }))) as any).body;
      const active = await call(g, () => accounts.approveAccount(req(g, gApprover, { version: requested.version, reason: 'Aprobada' },
        { accountId: requested.id }))) as any;
      return { id: active.id as string, clientId: holder };
    };
    const one = await open(), two = await open();
    // Fondos sintéticos imposibles sin pasivo: la transferencia falla antes por fondos o por contabilidad.
    await rejects(transfer(one.id, body(one, two.id, '10.00'), g.ownerId, g), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    assert.equal((await counts(g)).events, 0);
  });

  await t.test('13 llave comercial y autorización regulatoria: fallo cerrado', async () => {
    const restoreSubscription=await expiredAccountSubscription((text,values)=>sql(f,text,values),f.tenantId);
    clearSimulation(f.tenantId);
    try {
      await rejects(transfer(ana.id, body(ana, beto.id, '10.00')), 'ACCOUNTS_MODULE_UNAVAILABLE', 403);
    } finally { await restoreSubscription(); await simulate(f); }
    const h = await fixture('autorizacion');
    await liabilityRole(h);
    const hApprover = await member(h, 'aprobador'), hManager = await member(h, 'gestor'), hTeller = await member(h, 'cajero');
    for (const actor of [h.ownerId, hApprover, hManager, hTeller]) await declare(h, actor);
    const hProduct = await product(h, 'AHO-H', { transfersEnabled: true });
    const open = async () => {
      const holder = await customer(h);
      const requested = (await call(h, () => accounts.requestAccount(req(h, hManager, { productId: hProduct.id, clientId: holder,
        idempotencyKey: randomUUID() }))) as any).body;
      const active = await call(h, () => accounts.approveAccount(req(h, hApprover, { version: requested.version, reason: 'Aprobada' },
        { accountId: requested.id }))) as any;
      return { id: active.id as string, clientId: holder };
    };
    const one = await open(), two = await open();
    await authorizeTenant(h, 'SUSPENDED');
    await rejects(transfer(one.id, body(one, two.id, '10.00'), h.ownerId, h), 'ACCOUNT_AUTHORIZATION_REQUIRED', 409);
  });

  await t.test('14 conflicto de interés y declaración: también para OWNER y en la base', async () => {
    const outsider = await member(f, 'sin-declaracion');
    await rejects(transfer(ana.id, body(ana, beto.id, '10.00'), outsider), 'CONFLICT_DECLARATION_REQUIRED', 409);
    // La base exige lo mismo aunque se salte el servicio.
    await rejects(sql(f, `INSERT INTO customer_account_transfers(id,tenant_id,origin_account_id,destination_account_id,origin_client_id,
        destination_client_id,branch_id,currency,amount,concept,requires_approval,status,requested_by,idempotency_key,request_fingerprint)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,'DOP',10,'Directo',false,'PROCESSING',$7,gen_random_uuid(),repeat('a',64))`,
    [f.tenantId, ana.id, beto.id, ana.clientId, beto.clientId, f.branchId, outsider]), 'CONFLICT_DECLARATION_REQUIRED');
  });

  await t.test('15 escrituras directas: movimiento de transferencia suelto, hecho compartido y PROCESSING al COMMIT', async () => {
    const event = (await sql(f, `SELECT accounting_event_id AS id FROM customer_account_transfers WHERE tenant_id=$1 AND status='EXECUTED'
      LIMIT 1`, [f.tenantId])).rows[0].id as string;
    // Un TRANSFER_* sin su operación no llega al COMMIT; ni comparte hecho con un depósito.
    await rejects(sql(f, `INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
        operational_date,created_by,source_module,source_type,idempotency_key,request_fingerprint)
      VALUES($1,$2,1,'TRANSFER_IN','CREDIT',10,'DOP',$3::date,$4,'tests','customer_account_transfer',gen_random_uuid(),repeat('a',64))`,
    [f.tenantId, beto.id, day, f.ownerId]), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // Con un hecho que no es de transferencia (un depósito) tampoco: la guarda 169 lo rechaza.
    await rejects(sql(f, `INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
        operational_date,created_by,source_module,source_type,source_id,idempotency_key,request_fingerprint,accounting_event_id)
      SELECT $1,$2,1,'TRANSFER_IN','CREDIT',e.amount,'DOP',$3::date,$4,'tests','customer_account_transfer',gen_random_uuid(),
        gen_random_uuid(),repeat('a',64),e.id FROM accounting_events e
       WHERE e.tenant_id=$1 AND e.operation_type='CUSTOMER_ACCOUNT_DEPOSIT' AND e.reversal_of_event_id IS NULL LIMIT 1`,
    [f.tenantId, beto.id, day, f.ownerId]), 'ACCOUNT_MOVEMENT_TRANSFER_SOURCE_INVALID');
    await rejects(sql(f, `INSERT INTO customer_account_movements(tenant_id,account_id,sequence,movement_type,direction,amount,currency,
        operational_date,created_by,source_module,source_type,source_id,idempotency_key,request_fingerprint,accounting_event_id)
      SELECT $1,$2,1,'CASH_DEPOSIT','CREDIT',e.amount,'DOP',$3::date,$4,'tests','forged',gen_random_uuid(),gen_random_uuid(),repeat('a',64),e.id
        FROM accounting_events e WHERE e.tenant_id=$1 AND e.id=$5`,
    [f.tenantId, beto.id, day, f.ownerId, event]), 'ACCOUNT_MOVEMENT_ACCOUNTING_SHARED');
    await rejects(withBranch(f, () => withTenant(f.tenantId, async client => {
      await client.query(`INSERT INTO customer_account_transfers(id,tenant_id,origin_account_id,destination_account_id,origin_client_id,
          destination_client_id,branch_id,currency,amount,concept,requires_approval,status,requested_by,idempotency_key,request_fingerprint)
        VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,$6,'DOP',10,'Sin piezas',false,'PROCESSING',$7,gen_random_uuid(),repeat('a',64))`,
      [f.tenantId, ana.id, beto.id, ana.clientId, beto.clientId, f.branchId, clerk]);
    })), 'ACCOUNT_TRANSFER_INCOMPLETE');
    // Historia, comprobantes y transferencias no se borran (tampoco el dueño de la tabla).
    await rejects(sql(f, 'DELETE FROM customer_account_transfers WHERE tenant_id=$1', [f.tenantId]), 'ACCOUNT_TRANSFER_IMMUTABLE');
    await rejects(sql(f, 'UPDATE customer_account_transfer_vouchers SET voucher_number=voucher_number WHERE tenant_id=$1', [f.tenantId]),
      'ACCOUNT_TRANSFER_IMMUTABLE');
    await rejects(sql(f, 'DELETE FROM customer_account_transfer_events WHERE tenant_id=$1', [f.tenantId]), 'ACCOUNT_TRANSFER_IMMUTABLE');
  });

  await t.test('16 reverso válido: reserva en destino, aprobación independiente, compensación de ambos y asiento inverso', async () => {
    const origin = await activeAccount(); await fund(origin, '3000.00', [['1000.00', 3]]);
    const destination = await activeAccount();
    const original = await transfer(origin.id, body(origin, destination.id, '1200.00'));
    const liabilityBefore = await liabilityTotals();
    const reversal = await requestReversal(original.id);
    assert.equal(reversal.status, 'PENDING');
    assert.equal((await balance(destination.id)).availableBalance, '0.00');
    await rejects(approveReversal(reversal, clerk), 'ACCOUNT_TRANSFER_SELF_APPROVAL', 403);
    const executed = await approveReversal(reversal);
    assert.equal(executed.status, 'EXECUTED');
    assert.match(executed.voucherNumber, /^MOV-/);
    assert.notEqual(executed.voucherNumber, original.voucherNumber);
    assert.equal((await balance(origin.id)).ledgerBalance, '3000.00');
    assert.equal((await balance(destination.id)).ledgerBalance, '0.00');
    const links = (await sql(f, `SELECT m.id, m.reversal_of, m.direction, m.movement_type, m.consumed_hold_id FROM customer_account_movements m
       WHERE m.tenant_id=$1 AND m.id IN ($2,$3) ORDER BY m.direction`, [f.tenantId, executed.creditMovementId, executed.debitMovementId])).rows;
    assert.deepEqual(links.map(l => [l.movement_type, l.direction, l.reversal_of]),
      [['TRANSFER_OUT', 'CREDIT', original.debitMovementId], ['TRANSFER_IN', 'DEBIT', original.creditMovementId]]);
    assert.equal(links[1].consumed_hold_id, reversal.holdId);
    const events = (await sql(f, `SELECT o.status, o.reversed_by_event_id, r.reversal_of_event_id FROM accounting_events o
        JOIN accounting_events r ON r.tenant_id=o.tenant_id AND r.id=o.reversed_by_event_id WHERE o.tenant_id=$1 AND o.id=$2`,
    [f.tenantId, original.accountingEventId])).rows[0];
    assert.equal(events.status, 'REVERSED');
    assert.equal(events.reversal_of_event_id, original.accountingEventId);
    assert.deepEqual(await liabilityTotals(), liabilityBefore);
    // Un solo reverso por transferencia.
    await rejects(requestReversal(original.id), 'ACCOUNT_TRANSFER_ALREADY_REVERSED', 409);
    const detail = await call(f, () => transfers.transferDetail(req(f, f.ownerId, {}, { transferId: original.id }))) as any;
    assert.equal(detail.reversals.length, 1);
    assert.equal(detail.reversalStatus, 'EXECUTED');
    await reconcile();
  });

  await t.test('17 fondos del destino ya usados: incidencia sin dinero ni sobregiro; solo se cancela', async () => {
    const origin = await activeAccount(); await fund(origin, '2000.00', [['1000.00', 2]]);
    const destination = await activeAccount();
    const original = await transfer(origin.id, body(origin, destination.id, '1500.00'));
    const onward = await activeAccount();
    await transfer(destination.id, body(destination, onward.id, '1000.00'));
    const before = await counts();
    const incident = await requestReversal(original.id);
    assert.equal(incident.status, 'REVIEW_REQUIRED');
    assert.equal(incident.reviewReason, 'DESTINATION_FUNDS_INSUFFICIENT');
    assert.equal(incident.holdId, null);
    const after = await counts();
    assert.equal(after.movements, before.movements);
    assert.equal(after.events, before.events);
    assert.equal((await balance(destination.id)).ledgerBalance, '500.00');
    await rejects(approveReversal(incident), 'ACCOUNT_TRANSFER_TRANSITION_INVALID', 409);
    const closed = await call(f, () => transfers.cancelTransferReversal(req(f, clerk, { version: incident.version,
      reason: 'Regularización por otra vía autorizada' }, { reversalId: incident.id }))) as any;
    assert.equal(closed.status, 'CANCELLED');
  });

  await t.test('18 reverso que vence libera su reserva; replay del reverso devuelve el mismo', async () => {
    const origin = await activeAccount(); await fund(origin, '1000.00', [['1000.00', 1]]);
    const destination = await activeAccount();
    const original = await transfer(origin.id, body(origin, destination.id, '300.00'));
    const key = randomUUID();
    const reversal = await requestReversal(original.id, clerk, key);
    const replay = await requestReversal(original.id, clerk, key);
    assert.equal(replay.replayed, true);
    assert.equal(replay.id, reversal.id);
    await age('customer_account_transfer_reversals', reversal.id);
    assert.ok(await transfers.expireAccountTransfers(f.tenantId) >= 1);
    const hold = (await sql(f, 'SELECT status FROM customer_account_holds WHERE tenant_id=$1 AND id=$2', [f.tenantId, reversal.holdId])).rows[0];
    assert.equal(hold.status, 'EXPIRED');
    assert.equal((await balance(destination.id)).availableBalance, '300.00');
  });

  await t.test('19 estado de cuenta: enviadas, recibidas y reversos con contraparte enmascarada', async () => {
    const origin = await activeAccount(); await fund(origin, '1000.00', [['1000.00', 1]]);
    const destination = await activeAccount();
    const original = await transfer(origin.id, body(origin, destination.id, '400.00'));
    await approveReversal(await requestReversal(original.id));
    const rq = (accountId: string) => {
      const value = req(f, f.ownerId, {}, { accountId }); value.query = { from: day, to: day } as never; return value;
    };
    const sent = await call(f, () => statements.accountStatement(rq(origin.id))) as any;
    assert.deepEqual(sent.items.map((m: any) => m.kind).sort(), ['DEPOSIT', 'TRANSFER_OUT', 'TRANSFER_OUT_REVERSAL']);
    const out = sent.items.find((m: any) => m.kind === 'TRANSFER_OUT');
    assert.equal(out.concept, 'Transferencia enviada');
    assert.equal(out.counterpart, `••••${destination.number.slice(-4)}`);
    assert.equal(sent.summary.closingBalance, '1000.00');
    const received = await call(f, () => statements.accountStatement(rq(destination.id))) as any;
    assert.deepEqual(received.items.map((m: any) => m.kind).sort(), ['TRANSFER_IN', 'TRANSFER_IN_REVERSAL']);
    assert.equal(received.summary.closingBalance, '0.00');
    const issued = await call(f, () => statements.issueStatement(req(f, f.ownerId, { from: day, to: day, idempotencyKey: randomUUID() },
      { accountId: destination.id }))) as any;
    assert.equal(issued.status, 201);
  });

  // ---- 193: transferencias entre sucursales de la misma empresa (mismo titular, misma moneda) ----
  const branch2 = randomUUID();
  async function branchTwo() {
    await sql(f, `INSERT INTO branches (id, tenant_id, code, name, status, is_main, timezone, created_by, currency)
      VALUES ($1,$2,'SUC-TRF','Sucursal transferencias','ACTIVE',false,'America/Santo_Domingo',$3,'DOP')`, [branch2, f.tenantId, f.ownerId]);
  }
  /** Una cuenta del mismo titular en la otra sucursal: la sucursal de una cuenta es la de servicio de su titular al solicitarla. */
  async function accountAt(branchId: string, clientId: string) {
    const original = (await sql(f, 'SELECT servicing_branch_id FROM clients WHERE tenant_id=$1 AND id=$2', [f.tenantId, clientId])).rows[0].servicing_branch_id;
    await sql(f, 'UPDATE clients SET servicing_branch_id=$3 WHERE tenant_id=$1 AND id=$2', [f.tenantId, clientId, branchId]);
    try { return await activeAccount(f, plain.id, clientId); }
    finally { await sql(f, 'UPDATE clients SET servicing_branch_id=$3 WHERE tenant_id=$1 AND id=$2', [f.tenantId, clientId, original]); }
  }
  const lineBranches = async (entryId: string) => (await sql(f, `SELECT l.direction, l.branch_id, l.amount::text AS amount
    FROM accounting_journal_lines l WHERE l.tenant_id=$1 AND l.entry_id=$2 ORDER BY l.direction`, [f.tenantId, entryId])).rows;

  await t.test('20 entre sucursales: mismo titular, un hecho, dos movimientos y cada línea en la sucursal de su cuenta', async () => {
    await branchTwo();
    const origin = await activeAccount(); await fund(origin, '3000.00', [['1000.00', 3]]);
    const remote = await accountAt(branch2, origin.clientId);
    const before = await counts();
    const liabilityBefore = await liabilityTotals();
    const result = await transfer(origin.id, body(origin, remote.id, '900.00'));
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.branchId, f.branchId, 'la transferencia es de la sucursal de origen');
    assert.equal(result.destinationBranchId, branch2);
    assert.equal(result.destinationBranchName, 'Sucursal transferencias');
    const after = await counts();
    assert.deepEqual([after.executed - before.executed, after.movements - before.movements, after.events - before.events, after.entries - before.entries,
      after.vouchers - before.vouchers, after.cash - before.cash], [1, 2, 1, 1, 1, 0]);
    assert.equal((await balance(origin.id)).ledgerBalance, '2100.00');
    assert.equal((await balance(remote.id)).ledgerBalance, '900.00');
    // Contabilidad: débito en la sucursal de origen, crédito en la de destino; sin cuentas puente.
    assert.deepEqual(await lineBranches(result.journalEntryId ?? (await sql(f, 'SELECT journal_entry_id FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2', [f.tenantId, result.id])).rows[0].journal_entry_id),
      [{ direction: 'CREDIT', branch_id: branch2, amount: '900.00' }, { direction: 'DEBIT', branch_id: f.branchId, amount: '900.00' }]);
    assert.deepEqual(await liabilityTotals(), { gl: liabilityBefore.gl, sub: liabilityBefore.sub }, 'el pasivo total no cambia');
    // Ambas cuentas ven el movimiento con su comprobante y la contraparte enmascarada.
    const sent = await call(f, () => statements.accountStatement(req(f, f.ownerId, {}, { accountId: origin.id }))) as any;
    const received = await call(f, () => statements.accountStatement(req(f, f.ownerId, {}, { accountId: remote.id }))) as any;
    assert.ok(sent.items.some((m: any) => m.kind === 'TRANSFER_OUT' && m.voucher === result.voucherNumber));
    assert.ok(received.items.some((m: any) => m.kind === 'TRANSFER_IN' && m.voucher === result.voucherNumber));
    const voucher = await call(f, () => transfers.transferVoucher(req(f, f.ownerId, {}, { transferId: result.id }))) as any;
    assert.deepEqual([voucher.snapshot.origin.branchName, voucher.snapshot.destination.branchName], [(await sql(f, 'SELECT name FROM branches WHERE id=$1', [f.branchId])).rows[0].name, 'Sucursal transferencias']);
    // Reverso: restituye saldos y el asiento inverso conserva las sucursales.
    const reversal = await requestReversal(result.id);
    const executed = await approveReversal(reversal);
    assert.equal(executed.status, 'EXECUTED');
    assert.equal((await balance(origin.id)).ledgerBalance, '3000.00');
    assert.equal((await balance(remote.id)).ledgerBalance, '0.00');
    assert.deepEqual(await liabilityTotals(), liabilityBefore);
    await reconcile();
  });

  await t.test('20b entre sucursales: fondos, restricciones y titular declarado inválido se rechazan sin dejar piezas', async () => {
    const origin = await activeAccount(); await fund(origin, '1000.00', [['1000.00', 1]]);
    const stranger = await customer(f, branch2);
    const foreign = await activeAccount(f, plain.id, stranger);
    const before = await counts();
    const remote = await accountAt(branch2, origin.clientId);
    await rejects(transfer(origin.id, body(origin, remote.id, '999999.00')), 'ACCOUNT_INSUFFICIENT_FUNDS', 422);
    await call(f, () => accounts.restrictAccount(req(f, manager, { restriction: 'NO_CREDITS', reason: 'Embargo de prueba', version: 2 }, { accountId: remote.id })));
    await rejects(transfer(origin.id, body(origin, remote.id, '10.00')), 'ACCOUNT_TRANSFER_DESTINATION_RESTRICTED', 409);
    const after = await counts();
    assert.deepEqual({ ...after, audits: 0 }, { ...before, audits: 0 }, 'ningún rechazo deja piezas');
    // La guarda de la base lo exige también si alguien intenta saltarse el servicio.
    await assert.rejects(sql(f, `INSERT INTO customer_account_transfers (tenant_id,origin_account_id,destination_account_id,origin_client_id,
        destination_client_id,branch_id,currency,amount,concept,requires_approval,status,requested_by,idempotency_key,request_fingerprint)
      VALUES ($1,$2,$3,$4,$5,$6,'DOP',10,'directo',false,'PROCESSING',$7,gen_random_uuid(),repeat('a',64))`,
      [f.tenantId, origin.id, foreign.id, origin.clientId, origin.clientId, f.branchId, clerk]), /ACCOUNT_TRANSFER_HOLDER_INVALID/);
  });

  await t.test('20c entre sucursales: el destino solo se identifica dentro del alcance de sucursal de quien opera', async () => {
    const origin = await activeAccount();
    const remote = await accountAt(branch2, origin.clientId);
    const lookup = (context: Fixture['branchContext']) => runWithBranchContext(context, async () => {
      const value = req(f, clerk, {}, { accountId: origin.id }); value.query = { accountNumber: remote.number } as never;
      return transfers.transferDestination(value) as Promise<any>;
    });
    const seen = await lookup(f.branchContext);
    assert.deepEqual([seen.eligible, seen.sameBranch, seen.branchName, seen.reasons], [true, false, 'Sucursal transferencias', []]);
    assert.equal(seen.holderName.includes('Transferente'), false, 'el titular sale enmascarado');
    // Con acceso solo a la sucursal de origen la cuenta de destino no existe para esa sesión (RLS): no se filtra ni su número.
    const limited = { ...f.branchContext, mode: 'BRANCH' as const, branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId] };
    await assert.rejects(lookup(limited as never), (error: { code?: string }) => error.code === 'ACCOUNT_TRANSFER_DESTINATION_NOT_FOUND');
    await assert.rejects(runWithBranchContext(limited as never, () => transfers.createTransfer(req(f, clerk, body(origin, remote.id, '10.00'), { accountId: origin.id }))), (error: { status?: number }) => error.status === 404);
    //194: otro titular en otra sucursal se identifica bajo las mismas reglas.
    const other = await activeAccount(f, plain.id, await customer(f, branch2));
    const blocked = await runWithBranchContext(f.branchContext, async () => {
      const value = req(f, clerk, {}, { accountId: origin.id }); value.query = { accountNumber: other.number } as never;
      return transfers.transferDestination(value) as Promise<any>;
    });
    assert.deepEqual([blocked.eligible, blocked.reasons], [true, []]);
  });

  await t.test('20e distintos titulares entre sucursales: ejecución, idempotencia, contabilidad, reverso y conciliación', async () => {
    const origin = await activeAccount(); await fund(origin, '2000.00', [['1000.00', 2]]);
    const destination = await activeAccount(f, plain.id, await customer(f, branch2));
    const before = await liabilityTotals(), request = body(origin, destination.id, '350.00');
    const result = await transfer(origin.id, request);
    assert.equal(result.status, 'EXECUTED');
    assert.equal(result.destinationBranchId, branch2);
    assert.equal((await balance(origin.id)).ledgerBalance, '1650.00');
    assert.equal((await balance(destination.id)).ledgerBalance, '350.00');
    const replay = await transfer(origin.id, request);assert.equal(replay.id, result.id);
    const journal = (await sql(f, 'SELECT journal_entry_id FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2',[f.tenantId,result.id])).rows[0].journal_entry_id;
    assert.deepEqual(await lineBranches(journal), [{direction:'CREDIT',branch_id:branch2,amount:'350.00'},{direction:'DEBIT',branch_id:f.branchId,amount:'350.00'}]);
    assert.deepEqual(await liabilityTotals(), before);
    await approveReversal(await requestReversal(result.id));
    assert.equal((await balance(origin.id)).ledgerBalance, '2000.00');
    assert.equal((await balance(destination.id)).ledgerBalance, '0.00');
    assert.deepEqual(await liabilityTotals(), before);
    await reconcile();
  });

  await t.test('20d entre sucursales: umbral de aprobación, reserva y aprobación de otra persona; el panel no lo cuenta como captación', async () => {
    const origin = await activeAccount(f, controlled.id); await fund(origin, '9000.00', [['1000.00', 9]]);
    const remote = await accountAt(branch2, origin.clientId);
    const pending = await transfer(origin.id, body(origin, remote.id, '6000.00'));
    assert.equal(pending.status, 'PENDING'); assert.equal(pending.requiresApproval, true);
    assert.equal((await balance(origin.id)).availableBalance, '3000.00', 'la reserva retiene los fondos');
    const executed = await approve(pending);
    assert.equal(executed.status, 'EXECUTED');
    const rows = await lineBranches((await sql(f, 'SELECT journal_entry_id FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2', [f.tenantId, pending.id])).rows[0].journal_entry_id);
    assert.deepEqual(rows.map(r => r.branch_id).sort(), [branch2, f.branchId].sort());
    // Panel de cuentas: las transferencias internas no son captación ni retiro (ni por sucursal ni en total).
    const range = { from: day, to: day } as never;
    const panel = async (extra: Record<string, string> = {}) => {
      const value = req(f, f.ownerId); value.query = { ...(range as object), ...extra } as never;
      return (await call(f, () => dashboard.accountDashboard(value)) as any).blocks[0];
    };
    const all = await panel();
    assert.equal(all.bridge.transfers, '0.00', 'con todas las sucursales las transferencias se compensan');
    const atOrigin = await panel({ branchId: f.branchId });
    const atDestination = await panel({ branchId: branch2 });
    assert.equal(atOrigin.period.withdrawals, all.period.withdrawals, 'la transferencia no cuenta como retiro en la sucursal de origen');
    assert.equal(atDestination.period.deposits, '0.00', 'ni como depósito en la de destino');
    assert.equal(atDestination.bridge.transfers, '6000.00'); assert.notEqual(atOrigin.bridge.transfers, '0.00');
    await reconcile();
  });

  await t.test('20f distintos titulares entre sucursales: concurrencia, reserva, alcance del aprobador y segregación', async () => {
    const origin=await activeAccount(f,controlled.id);await fund(origin,'9000.00',[['1000.00',9]]);
    const destination=await activeAccount(f,plain.id,await customer(f,branch2));
    const request=body(origin,destination.id,'6000.00');
    const [first,second]=await Promise.all([transfer(origin.id,request),transfer(origin.id,request)]);
    assert.equal(first.id,second.id);assert.equal(first.status,'PENDING');
    assert.equal((await balance(origin.id)).availableBalance,'3000.00');
    await rejects(approve(first,clerk),'ACCOUNT_TRANSFER_SELF_APPROVAL',403);
    const limited={...f.branchContext,mode:'BRANCH' as const,branchId:f.branchId,canViewAll:false,allowedBranchIds:[f.branchId]};
    await assert.rejects(runWithBranchContext(limited as never,()=>transfers.approveTransfer(req(f,approver,{version:first.version,reason:'Alcance limitado'},{transferId:first.id}))), (e:{status?:number})=>e.status===404);
    assert.equal((await balance(origin.id)).availableBalance,'3000.00');
    const executed=await approve(first);assert.equal(executed.status,'EXECUTED');
    assert.equal((await balance(destination.id)).ledgerBalance,'6000.00');
    assert.equal((await balance(origin.id)).ledgerBalance,'3000.00');
    assert.equal((await balance(origin.id)).availableBalance,'3000.00');
    await reconcile();
  });

  await t.test('21 aislamiento: sin contexto no hay filas; préstamos siguen sin cuentas', async () => {
    const leak = await pool.query(`SELECT set_config('app.tenant_id','',false), (SELECT count(*)::int FROM customer_account_transfers) AS n`);
    assert.equal(leak.rows[0].n, 0);
    const loanColumns = await pool.query(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public'
      AND table_name IN ('loans','payments','payment_allocations','loan_installments','loan_disbursements') AND column_name='account_id'`);
    assert.equal(loanColumns.rows[0].n, 0);
    await reconcile();
  });
});
