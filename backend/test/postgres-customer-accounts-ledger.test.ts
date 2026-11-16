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
 * Cuentas de Clientes fase 2A (162) sobre PostgreSQL desechable: subledger,
 * saldos derivados, retenciones/reservas, concurrencia e idempotencia.
 *
 * En 162 ningún tipo monetario real estaba habilitado; desde 163 CASH_DEPOSIT
 * y desde 164 CASH_WITHDRAWAL, ambos con su hecho contable obligatorio (todos
 * los demás RESERVED y con contabilidad obligatoria). Para ejercitar el motor, esta prueba registra en
 * el clúster desechable dos tipos sintéticos TEST_* sin contabilidad, como
 * dueño de los objetos. No se crean asientos ni hechos contables ficticios.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts162-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-ledger');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('PostgreSQL 162: subledger de cuentas, saldos derivados y retenciones', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { purgeTenant } = await import('./helpers/purge-tenant.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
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

  // Tipos sintéticos solo de esta base desechable (el catálogo real no se toca).
  await pool.query(`INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES
    ('TEST_CREDIT','Crédito sintético de prueba','CREDIT','ADJUSTMENT','ENABLED',false),
    ('TEST_DEBIT','Débito sintético de prueba','DEBIT','ADJUSTMENT','ENABLED',false),
    ('TEST_ACCOUNTED','Crédito sintético con contabilidad','CREDIT','ADJUSTMENT','ENABLED',true)
    ON CONFLICT (code) DO NOTHING`);

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}, query: Record<string, string> = {}) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
    value.query = query as Request['query'];
    return value;
  };
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);
  async function rejects(work: Promise<unknown>, code: string, status?: number) {
    await assert.rejects(work, (error: { code?: string; status?: number; message?: string }) => {
      assert.equal(error.code === code || error.message === code, true, `${error.code} ${error.message} ≠ ${code}`);
      if (status) assert.equal(error.status, status);
      return true;
    });
  }
  async function fixture(label: string) {
    const client = await pool.connect();
    try {
      const f = await seedCashTenant(client, { label: `LED ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
        status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    } finally { client.release(); }
    const f = fixtures.at(-1)!;
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC } });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: process.env.DATABASE_URL });
    await grantPlatformEligibility(f.tenantId);
    return f;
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
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,'Luis','Ahorrista','8095550162',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
    return id;
  }
  const declare = (f: Fixture, actor: string) =>
    call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));

  const f = await fixture('motor');
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor'), teller = await member(f, 'operador');
  for (const actor of [f.ownerId, approver, manager, teller]) await declare(f, actor);
  const product = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-LED', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro subledger', changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as any;
  const productMin = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-MIN', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro con mínimo', changeReason: 'Producto con saldo mínimo', requiresIdentityDocument: false,
      minBalance: '50.00' } }))) as any;
  const today = (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;

  async function activeAccount(productId = product.id, holder?: string) {
    const clientId = holder ?? await customer(f);
    const requested = (await call(f, () => accounts.requestAccount(req(f, manager,
      { productId, clientId, idempotencyKey: randomUUID() }))) as any).body;
    const active = await call(f, () => accounts.approveAccount(req(f, approver, { version: requested.version, reason: 'Aprobada' },
      { accountId: requested.id }))) as any;
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id as string, clientId, version: active.version as number };
  }
  type PostExtra = { key?: string; reversalOf?: string; consumedHoldId?: string; actor?: string; date?: string; type?: string };
  const post = (accountId: string, direction: 'CREDIT' | 'DEBIT', amount: string, extra: PostExtra = {}) =>
    withBranch(f, () => withTenant(f.tenantId, c => ledger.postMovement(c, {
      tenantId: f.tenantId, accountId, movementType: extra.type ?? (direction === 'CREDIT' ? 'TEST_CREDIT' : 'TEST_DEBIT'),
      direction, amount, currency: 'DOP', operationalDate: extra.date ?? today, actorId: extra.actor ?? teller,
      sourceModule: 'tests', sourceType: 'ledger_fixture', idempotencyKey: extra.key ?? randomUUID(),
      documentReferences: [{ kind: 'TEST', reference: 'fixture' }],
      reversalOf: extra.reversalOf ?? null, consumedHoldId: extra.consumedHoldId ?? null })));
  const balance = async (accountId: string, asOf?: string) =>
    call(f, () => ledger.accountBalance(req(f, f.ownerId, {}, { accountId }, asOf ? { asOf } : {}))) as Promise<any>;

  await t.test('cuenta nueva: saldo cero exacto y fuente SUBLEDGER, depósitos y retiros integrados (163/164)', async () => {
    const account = await activeAccount();
    const snapshot = await balance(account.id);
    assert.deepEqual([snapshot.ledgerBalance, snapshot.heldBalance, snapshot.minimumBalance, snapshot.availableBalance],
      ['0.00', '0.00', '0.00', '0.00']);
    assert.equal(snapshot.balanceSource, 'SUBLEDGER');
    assert.equal(snapshot.monetaryOperations, 'CASH_DEPOSITS_WITHDRAWALS_TRANSFERS_AND_LOAN_PAYMENTS');
    const detail = await call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    assert.equal(detail.ledgerBalance, '0.00');
    assert.equal(detail.availableBalance, '0.00');
    const history = await call(f, () => ledger.accountMovements(req(f, f.ownerId, {}, { accountId: account.id }))) as any;
    assert.equal(history.total, 0);
    const minimum = await activeAccount(productMin.id);
    // Saldo mínimo exigido sobre una cuenta vacía: el disponible se informa negativo, sin recorte.
    assert.deepEqual([(await balance(minimum.id)).minimumBalance, (await balance(minimum.id)).availableBalance], ['50.00', '-50.00']);
  });

  await t.test('tipos monetarios reales: contabilidad obligatoria; solo CASH_DEPOSIT (163), CASH_WITHDRAWAL (164), TRANSFER_* (169), LOAN_* (170), INTEREST_CREDIT (173), FEE_DEBIT (188) y BANK_TRANSFER_IN/CHECK_DEPOSIT (189) habilitados', async () => {
    const account = await activeAccount();
    // 163/164 habilitan depósito y retiro, pero nunca sin su hecho contable:
    // fuera de su operación integrada con Caja y Contabilidad es imposible.
    await rejects(post(account.id, 'CREDIT', '10.00', { type: 'CASH_DEPOSIT' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    await rejects(post(account.id, 'DEBIT', '10.00', { type: 'CASH_WITHDRAWAL' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // 169 habilita las transferencias, también siempre con su hecho contable; las comisiones siguen reservadas.
    await rejects(post(account.id, 'DEBIT', '10.00', { type: 'TRANSFER_OUT' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // 170 habilita los pagos de préstamos desde la cuenta, también siempre con el hecho del cobro.
    await rejects(post(account.id, 'DEBIT', '10.00', { type: 'LOAN_PAYMENT' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // 173 habilita la acreditación de intereses, también siempre con el hecho de su período liquidado.
    await rejects(post(account.id, 'CREDIT', '10.00', { type: 'INTEREST_CREDIT' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    // 188 habilita la comisión de mantenimiento, también siempre con el hecho de su cobro.
    // 188: un FEE_DEBIT sin su cobro de comisión lo rechaza antes la guarda propia de la comisión.
    await rejects(post(account.id, 'DEBIT', '10.00', { type: 'FEE_DEBIT' }), 'ACCOUNT_FEE_MOVEMENT_INVALID');
    // 189 habilita transferencias bancarias y cheques: solo los acredita la confirmación de su depósito bancario.
    await rejects(post(account.id, 'CREDIT', '10.00', { type: 'BANK_TRANSFER_IN' }), 'ACCOUNT_BANK_DEPOSIT_MOVEMENT_INVALID');
    await rejects(post(account.id, 'CREDIT', '10.00', { type: 'CHECK_DEPOSIT' }), 'ACCOUNT_BANK_DEPOSIT_MOVEMENT_INVALID');
    await rejects(post(account.id, 'CREDIT', '10.00', { type: 'TEST_ACCOUNTED' }), 'ACCOUNT_MOVEMENT_ACCOUNTING_REQUIRED');
    await rejects(post(account.id, 'DEBIT', '10.00', { type: 'TEST_CREDIT' }), 'ACCOUNT_MOVEMENT_DIRECTION_INVALID');
    const types = await pool.query(`SELECT code FROM account_movement_types WHERE status='ENABLED' AND code NOT LIKE 'TEST\\_%'`);
    assert.deepEqual(types.rows.map(row => row.code).sort(), ['BANK_TRANSFER_IN', 'CASH_DEPOSIT', 'CASH_WITHDRAWAL', 'CHECK_DEPOSIT', 'FEE_DEBIT', 'INTEREST_CREDIT', 'LOAN_PAYMENT', 'LOAN_PRINCIPAL_PAYMENT', 'TRANSFER_IN', 'TRANSFER_OUT']);
    await assert.rejects(pool.query(`UPDATE account_movement_types SET requires_accounting_event=false WHERE code='CASH_DEPOSIT'`),
      /ACCOUNT_CATALOG_IMMUTABLE/);
    assert.equal((await balance(account.id)).ledgerBalance, '0.00');
  });

  await t.test('saldo reconstruido con precisión decimal exacta, a una fecha y con saldo corrido', async () => {
    const account = await activeAccount();
    for (const amount of ['0.10', '0.20', '0.10', '0.20', '0.10', '0.20']) await post(account.id, 'CREDIT', amount);
    assert.equal((await balance(account.id)).ledgerBalance, '0.90');
    await post(account.id, 'CREDIT', '9999999999999998.10');
    assert.equal((await balance(account.id)).ledgerBalance, '9999999999999999.00');
    await post(account.id, 'DEBIT', '9999999999999998.99');
    assert.equal((await balance(account.id)).ledgerBalance, '0.01');
    await assert.rejects(post(account.id, 'CREDIT', '0.001'), /Importe inválido/);
    // A una fecha anterior al primer movimiento: cero; hoy: el saldo completo.
    const yesterday = (await pool.query(`SELECT ($1::date - 1)::text AS d`, [today])).rows[0].d;
    assert.equal((await balance(account.id, yesterday)).ledgerBalance, '0.00');
    assert.equal((await balance(account.id, today)).ledgerBalance, '0.01');
    const page = await call(f, () => ledger.accountMovements(req(f, f.ownerId, {}, { accountId: account.id },
      { pageSize: '3', page: '1' }))) as any;
    assert.equal(page.total, 8);
    assert.deepEqual(page.items.map((m: any) => m.sequence), ['8', '7', '6']);
    assert.equal(page.items[0].balanceAfter, '0.01');
    assert.equal(page.items[1].balanceAfter, '9999999999999999.00');
    const debits = await call(f, () => ledger.accountMovements(req(f, f.ownerId, {}, { accountId: account.id },
      { direction: 'DEBIT', from: today, to: today }))) as any;
    assert.deepEqual([debits.total, debits.period.debits, debits.period.credits, debits.period.openingBalance],
      [1, '9999999999999998.99', '0.00', '0.00']);
    const one = await call(f, () => ledger.accountMovement(req(f, f.ownerId, {}, { accountId: account.id,
      movementId: page.items[0].id }))) as any;
    assert.equal(one.amount, '9999999999999998.99');
    assert.deepEqual(one.documentReferences, [{ kind: 'TEST', reference: 'fixture' }]);
  });

  await t.test('movimientos inmutables: sin UPDATE, DELETE ni TRUNCATE, también para el dueño', async () => {
    const account = await activeAccount();
    const { id } = await post(account.id, 'CREDIT', '5.00');
    await assert.rejects(sql(f, `UPDATE customer_account_movements SET amount=500 WHERE id=$1`, [id]), /ACCOUNT_HISTORY_IMMUTABLE/);
    await assert.rejects(sql(f, `DELETE FROM customer_account_movements WHERE id=$1`, [id]), /ACCOUNT_HISTORY_IMMUTABLE/);
    await assert.rejects(pool.query(`TRUNCATE customer_account_movements CASCADE`), /ACCOUNT_HISTORY_IMMUTABLE/);
    assert.equal((await balance(account.id)).ledgerBalance, '5.00');
  });

  await t.test('idempotencia: el mismo comando devuelve el mismo movimiento; otro con la misma clave se rechaza', async () => {
    const account = await activeAccount();
    const key = randomUUID();
    const first = await post(account.id, 'CREDIT', '25.00', { key });
    const replay = await post(account.id, 'CREDIT', '25.00', { key });
    assert.equal(replay.id, first.id);
    assert.equal(replay.replayed, true);
    await rejects(post(account.id, 'CREDIT', '26.00', { key }), 'IDEMPOTENCY_CONFLICT', 409);
    const concurrent = randomUUID();
    const results = await Promise.all(Array.from({ length: 5 }, () => post(account.id, 'CREDIT', '1.00', { key: concurrent })));
    assert.equal(new Set(results.map(item => item.id)).size, 1);
    assert.equal((await balance(account.id)).ledgerBalance, '26.00');
  });

  await t.test('sin sobregiro: el débito respeta disponible, saldo mínimo y nunca deja saldo negativo', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '100.00');
    await rejects(post(account.id, 'DEBIT', '100.01'), 'ACCOUNT_INSUFFICIENT_FUNDS');
    await post(account.id, 'DEBIT', '100.00');
    assert.equal((await balance(account.id)).ledgerBalance, '0.00');
    const minimum = await activeAccount(productMin.id);
    await post(minimum.id, 'CREDIT', '80.00');
    await rejects(post(minimum.id, 'DEBIT', '30.01'), 'ACCOUNT_INSUFFICIENT_FUNDS');
    await post(minimum.id, 'DEBIT', '30.00');
    assert.deepEqual([(await balance(minimum.id)).ledgerBalance, (await balance(minimum.id)).availableBalance], ['50.00', '0.00']);
  });

  await t.test('concurrencia: dos débitos simultáneos no comprometen los mismos fondos; secuencia sin huecos', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '100.00');
    const outcomes = await Promise.allSettled([post(account.id, 'DEBIT', '70.00'), post(account.id, 'DEBIT', '70.00')]);
    assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
    const failure = outcomes.find(item => item.status === 'rejected') as PromiseRejectedResult;
    assert.match(String(failure.reason?.message), /ACCOUNT_INSUFFICIENT_FUNDS/);
    assert.equal((await balance(account.id)).ledgerBalance, '30.00');
    await Promise.all(Array.from({ length: 12 }, () => post(account.id, 'CREDIT', '1.00')));
    const sequences = (await sql(f, `SELECT sequence FROM customer_account_movements WHERE account_id=$1 ORDER BY sequence`,
      [account.id])).rows.map(row => Number(row.sequence));
    assert.deepEqual(sequences, Array.from({ length: 14 }, (_, index) => index + 1));
    assert.equal((await balance(account.id)).ledgerBalance, '42.00');
  });

  await t.test('retención administrativa: no cambia el contable, reduce el disponible y la libera otra persona', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '100.00');
    const hold = await call(f, () => ledger.placeHold(req(f, manager, { amount: '40', reason: 'Orden de autoridad',
      idempotencyKey: randomUUID() }, { accountId: account.id }))) as any;
    assert.deepEqual([hold.status, hold.amount, hold.kind], ['ACTIVE', '40.00', 'ADMINISTRATIVE']);
    let snapshot = await balance(account.id);
    assert.deepEqual([snapshot.ledgerBalance, snapshot.heldBalance, snapshot.availableBalance], ['100.00', '40.00', '60.00']);
    await rejects(post(account.id, 'DEBIT', '60.01'), 'ACCOUNT_INSUFFICIENT_FUNDS');
    // Quien la colocó no la libera (servicio y base).
    await rejects(call(f, () => ledger.releaseHold(req(f, manager, { version: hold.version, reason: 'Propia' },
      { accountId: account.id, holdId: hold.id }))), 'ACCOUNT_HOLD_SELF_RELEASE', 403);
    await assert.rejects(sql(f, `UPDATE customer_account_holds SET status='RELEASED', closed_by=$2, close_reason='Directo',
      version=version+1 WHERE id=$1`, [hold.id, manager]), /ACCOUNT_HOLD_SELF_RELEASE/);
    const released = await call(f, () => ledger.releaseHold(req(f, approver, { version: hold.version, reason: 'Orden levantada' },
      { accountId: account.id, holdId: hold.id }))) as any;
    assert.equal(released.status, 'RELEASED');
    snapshot = await balance(account.id);
    assert.deepEqual([snapshot.heldBalance, snapshot.availableBalance], ['0.00', '100.00']);
    await assert.rejects(sql(f, `DELETE FROM customer_account_holds WHERE id=$1`, [hold.id]), /ACCOUNT_HISTORY_IMMUTABLE/);
    const events = (await sql(f, `SELECT event_type FROM customer_account_hold_events WHERE hold_id=$1 ORDER BY created_at`,
      [hold.id])).rows.map(row => row.event_type);
    assert.deepEqual(events, ['PLACED', 'RELEASED']);
    // Una retención mayor que el saldo se informa como disponible negativo, sin recorte.
    await call(f, () => ledger.placeHold(req(f, manager, { amount: '150.00', reason: 'Embargo total',
      idempotencyKey: randomUUID() }, { accountId: account.id })));
    assert.equal((await balance(account.id)).availableBalance, '-50.00');
    await rejects(post(account.id, 'DEBIT', '0.01'), 'ACCOUNT_INSUFFICIENT_FUNDS');
  });

  await t.test('retención con vencimiento: deja de contar al vencer y el mantenimiento la marca EXPIRED', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '10.00');
    const hold = await call(f, () => ledger.placeHold(req(f, manager, { amount: '10.00', reason: 'Bloqueo temporal',
      expiresAt: new Date(Date.now() + 1500).toISOString(), idempotencyKey: randomUUID() }, { accountId: account.id }))) as any;
    assert.equal((await balance(account.id)).availableBalance, '0.00');
    await sleep(1800);
    assert.equal((await balance(account.id)).availableBalance, '10.00');
    const changed = await withBranch(f, () => withTenant(f.tenantId, c => ledger.expireHolds(c, f.tenantId)));
    assert.ok(changed >= 1);
    const after = (await sql(f, `SELECT status FROM customer_account_holds WHERE id=$1`, [hold.id])).rows[0].status;
    assert.equal(after, 'EXPIRED');
  });

  await t.test('reserva operativa: compromete fondos, se consume con su débito una sola vez o se libera', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '100.00');
    const reserve = (input: { amount: string; key?: string }) => withBranch(f, () => withTenant(f.tenantId, c => ledger.reserveFunds(c, {
      tenantId: f.tenantId, accountId: account.id, amount: input.amount, currency: 'DOP', actorId: teller,
      reason: 'Retiro pendiente de aprobación', sourceModule: 'tests', sourceType: 'withdrawal_request',
      idempotencyKey: input.key ?? randomUUID() })));
    const first = await reserve({ amount: '60.00' });
    assert.equal((await balance(account.id)).availableBalance, '40.00');
    await rejects(reserve({ amount: '40.01' }), 'ACCOUNT_INSUFFICIENT_FUNDS');
    await rejects(post(account.id, 'DEBIT', '59.00', { consumedHoldId: first.id }), 'ACCOUNT_HOLD_NOT_CONSUMABLE');
    const consumed = await post(account.id, 'DEBIT', '60.00', { consumedHoldId: first.id });
    const hold = (await sql(f, `SELECT status, consumed_movement_id FROM customer_account_holds WHERE id=$1`, [first.id])).rows[0];
    assert.deepEqual([hold.status, hold.consumed_movement_id], ['CONSUMED', consumed.id]);
    let snapshot = await balance(account.id);
    assert.deepEqual([snapshot.ledgerBalance, snapshot.heldBalance, snapshot.availableBalance], ['40.00', '0.00', '40.00']);
    await rejects(post(account.id, 'DEBIT', '60.00', { consumedHoldId: first.id }), 'ACCOUNT_HOLD_NOT_CONSUMABLE');
    const second = await reserve({ amount: '30.00' });
    await withBranch(f, () => withTenant(f.tenantId, c => ledger.releaseReserve(c, { tenantId: f.tenantId, holdId: second.id,
      actorId: teller, reason: 'Retiro rechazado' })));
    snapshot = await balance(account.id);
    assert.deepEqual([snapshot.heldBalance, snapshot.availableBalance], ['0.00', '40.00']);
    // Dos reservas simultáneas no superan el disponible.
    const both = await Promise.allSettled([reserve({ amount: '30.00' }), reserve({ amount: '30.00' })]);
    assert.equal(both.filter(item => item.status === 'fulfilled').length, 1);
  });

  await t.test('compensación: un reverso por movimiento, sentido opuesto, sin reverso de reverso ni saldo negativo', async () => {
    const account = await activeAccount();
    const credit = await post(account.id, 'CREDIT', '50.00');
    const debit = await post(account.id, 'DEBIT', '20.00');
    await rejects(post(account.id, 'DEBIT', '49.00', { reversalOf: credit.id }), 'ACCOUNT_MOVEMENT_REVERSAL_INVALID');
    // Revertir el crédito dejaría el saldo en -20: rechazado.
    await rejects(post(account.id, 'DEBIT', '50.00', { reversalOf: credit.id, type: 'TEST_CREDIT' }), 'ACCOUNT_INSUFFICIENT_FUNDS');
    const reversal = await post(account.id, 'CREDIT', '20.00', { reversalOf: debit.id, type: 'TEST_DEBIT' });
    await rejects(post(account.id, 'CREDIT', '20.00', { reversalOf: debit.id, type: 'TEST_DEBIT' }), 'ACCOUNT_MOVEMENT_ALREADY_REVERSED');
    await rejects(post(account.id, 'DEBIT', '20.00', { reversalOf: reversal.id, type: 'TEST_DEBIT' }), 'ACCOUNT_MOVEMENT_REVERSAL_INVALID');
    await post(account.id, 'DEBIT', '50.00', { reversalOf: credit.id, type: 'TEST_CREDIT' });
    assert.equal((await balance(account.id)).ledgerBalance, '0.00');
    const original = await call(f, () => ledger.accountMovement(req(f, f.ownerId, {}, { accountId: account.id,
      movementId: debit.id }))) as any;
    assert.equal(original.reversedBy, reversal.id);
  });

  await t.test('estado y restricciones: suspensión, sin débitos, sin créditos y cierre solo con saldo cero', async () => {
    const account = await activeAccount();
    await post(account.id, 'CREDIT', '10.00');
    let version = account.version;
    const restrict = async (restriction: string) => {
      const result = await call(f, () => accounts.restrictAccount(req(f, manager, { version, restriction, reason: 'Prueba' },
        { accountId: account.id }))) as any;
      version = result.version;
    };
    await restrict('NO_DEBITS');
    await rejects(post(account.id, 'DEBIT', '1.00'), 'ACCOUNT_RESTRICTED');
    await post(account.id, 'CREDIT', '1.00');
    await restrict('NO_CREDITS');
    await rejects(post(account.id, 'CREDIT', '1.00'), 'ACCOUNT_RESTRICTED');
    await restrict('NONE');
    const suspended = await call(f, () => accounts.suspendAccount(req(f, manager, { version, reason: 'Revisión' },
      { accountId: account.id }))) as any;
    version = suspended.version;
    await rejects(post(account.id, 'CREDIT', '1.00'), 'ACCOUNT_NOT_OPERABLE');
    await rejects(call(f, () => accounts.closeAccount(req(f, manager, { version, reason: 'Cierre con saldo' },
      { accountId: account.id }))), 'ACCOUNT_CLOSE_BALANCE_NOT_ZERO');
    const reactivated = await call(f, () => accounts.reactivateAccount(req(f, manager, { version, reason: 'Fin revisión' },
      { accountId: account.id }))) as any;
    version = reactivated.version;
    await post(account.id, 'DEBIT', '11.00');
    await call(f, () => ledger.placeHold(req(f, manager, { amount: '1.00', reason: 'Retención previa al cierre',
      idempotencyKey: randomUUID() }, { accountId: account.id })));
    await rejects(call(f, () => accounts.closeAccount(req(f, manager, { version, reason: 'Cierre con retención' },
      { accountId: account.id }))), 'ACCOUNT_CLOSE_HOLDS_ACTIVE');
  });

  await t.test('conflicto de interés: el operador vinculado al titular no registra movimientos ni retenciones', async () => {
    const holder = await customer(f);
    const account = await activeAccount(product.id, holder);
    await post(account.id, 'CREDIT', '10.00');
    await call(f, () => identity.createLink(req(f, manager, { userId: teller, clientId: holder, reason: 'El operador es el titular' })));
    await rejects(post(account.id, 'CREDIT', '1.00'), 'ACCOUNT_CONFLICT_OF_INTEREST');
    await call(f, () => identity.createLink(req(f, approver, { userId: f.ownerId, clientId: holder, reason: 'Pariente del propietario' })));
    await rejects(call(f, () => ledger.placeHold(req(f, f.ownerId, { amount: '1.00', reason: 'Retención propia',
      idempotencyKey: randomUUID() }, { accountId: account.id }))), 'ACCOUNT_CONFLICT_OF_INTEREST', 403);
    await post(account.id, 'CREDIT', '1.00', { actor: manager });
    assert.equal((await balance(account.id)).ledgerBalance, '11.00');
  });

  await t.test('consulta propia y aislamiento: solo cuentas vinculadas; otra empresa no ve nada', async () => {
    const mine = await customer(f);
    const account = await activeAccount(product.id, mine);
    const foreign = await activeAccount();
    await post(account.id, 'CREDIT', '7.50');
    const viewer = await member(f, 'titular');
    await call(f, () => identity.createLink(req(f, manager, { userId: viewer, clientId: mine, reason: 'Titular verificado' })));
    const own = await call(f, () => ledger.myAccountBalance(req(f, viewer, {}, { accountId: account.id }))) as any;
    assert.equal(own.ledgerBalance, '7.50');
    const ownHistory = await call(f, () => ledger.myAccountMovements(req(f, viewer, {}, { accountId: account.id }))) as any;
    assert.equal(ownHistory.total, 1);
    assert.equal(ownHistory.items[0].createdBy, undefined);
    assert.equal(ownHistory.items[0].accountingEventId, undefined);
    await rejects(call(f, () => ledger.myAccountBalance(req(f, viewer, {}, { accountId: foreign.id }))), 'ACCOUNT_NOT_FOUND', 404);
    await rejects(call(f, () => ledger.myAccountMovements(req(f, viewer, {}, { accountId: randomUUID() }))), 'ACCOUNT_NOT_FOUND', 404);
    const g = await fixture('otra');
    await rejects(call(g, () => ledger.accountBalance(req(g, g.ownerId, {}, { accountId: account.id }))), 'ACCOUNT_NOT_FOUND', 404);
    await rejects(call(g, () => ledger.accountMovements(req(g, g.ownerId, {}, { accountId: account.id }))), 'ACCOUNT_NOT_FOUND', 404);
    const leaked = await withTenant(g.tenantId, c => c.query(`SELECT count(*)::int AS n FROM customer_account_movements`));
    assert.equal(leaked.rows[0].n, 0);
    await assert.rejects(withBranch(g, () => withTenant(g.tenantId, c => ledger.postMovement(c, {
      tenantId: g.tenantId, accountId: account.id, movementType: 'TEST_CREDIT', direction: 'CREDIT', amount: '1.00',
      currency: 'DOP', operationalDate: today, actorId: g.ownerId, sourceModule: 'tests', sourceType: 'ledger_fixture',
      idempotencyKey: randomUUID() }))), /ACCOUNT_NOT_FOUND|violates row-level security|foreign key/);
  });

  await t.test('fecha y moneda: sin fecha futura ni moneda distinta a la de la cuenta', async () => {
    const account = await activeAccount();
    const tomorrow = (await pool.query(`SELECT ($1::date + 1)::text AS d`, [today])).rows[0].d;
    await rejects(post(account.id, 'CREDIT', '1.00', { date: tomorrow }), 'ACCOUNT_MOVEMENT_DATE_INVALID');
    await assert.rejects(withBranch(f, () => withTenant(f.tenantId, c => ledger.postMovement(c, {
      tenantId: f.tenantId, accountId: account.id, movementType: 'TEST_CREDIT', direction: 'CREDIT', amount: '1.00',
      currency: 'USD', operationalDate: today, actorId: teller, sourceModule: 'tests', sourceType: 'ledger_fixture',
      idempotencyKey: randomUUID() }))), /ACCOUNT_MOVEMENT_CURRENCY_MISMATCH/);
  });

  await t.test('conciliación preparada: totales del subledger por moneda; el mayor se declara sin configurar', async () => {
    const result = await call(f, () => ledger.ledgerReconciliation(req(f, f.ownerId))) as any;
    const dop = result.subledger.find((row: any) => row.currency === 'DOP');
    const expected = (await sql(f, `SELECT COALESCE(sum(CASE WHEN direction='CREDIT' THEN amount ELSE -amount END),0)::numeric(20,2)::text AS v
      FROM customer_account_movements WHERE tenant_id=$1`, [f.tenantId])).rows[0].v;
    assert.equal(dop.ledger, expected);
    assert.equal(result.generalLedger.status, 'NOT_CONFIGURED');
    assert.equal(result.status, 'NOT_RECONCILED');
  });
});
