import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import express, { type Request } from 'express';
import pg from 'pg';
import { grantPlatformEligibility } from './helpers/platform-eligibility.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Reporte de movimientos de cuentas por período (2026-11-10): resumen por tipo y moneda con saldo inicial y final, y
 * CSV de cada movimiento. HTTP real sobre el router de Cuentas, PostgreSQL desechable y, con el arnés de seguridad, el
 * rol runtime sin BYPASSRLS. La conexión del dueño solo prepara lo que el runtime no puede.
 *
 * Los movimientos de hoy se crean con el motor real del subledger (postMovement) y tipos TEST_*. La historia con fechas
 * pasadas (depósitos, retiros, transferencias, pagos, intereses y reversos en otro mes) la escribe el superusuario del
 * clúster desechable con `session_replication_role = replica`, como la suite de inactividad; sin
 * `SECURITY_SWEEP_ADMIN_URL` esa parte se omite. Todo lo que se consulta corre como runtime.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-movements-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-accounts-movements');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;

test('PostgreSQL: reporte de movimientos de cuentas por período', { skip: !enabled }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { accountsRouter } = await import('../src/modules/accounts/accounts.routes.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const ledger = await import('../src/modules/accounts/account-ledger.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const { verifyEnvelope } = await import('../src/modules/accounts/regulatory-authorization.js');
  const { importVerifiedAuthorization, closeRegulatoryPool } = await import('../src/modules/accounts/regulatory-import.repository.js');
  const { selectSimulation } = await import('../src/modules/subscriptions/dev-subscription.service.js');
  type Fixture = Awaited<ReturnType<typeof seedCashTenant>>;

  const ownerUrl = process.env.SECURITY_SWEEP_OWNER_URL ?? process.env.DATABASE_URL;
  const fixtures: Fixture[] = [];
  const users: string[] = [];
  let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;
  t.after(async () => {
    if (server) await new Promise<void>((resolve) => { server!.close(() => resolve()); });
    try {
      await purgeAsOwner(pool, fixtures.map(f => f.tenantId), [...fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId]), ...users]);
    } finally { await closeRegulatoryPool(); await pool.end(); }
  });

  // Tipos sintéticos solo de esta base desechable (el catálogo real no se toca); requieren al dueño.
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    await owner.query(`INSERT INTO account_movement_types(code,label,direction,family,status,requires_accounting_event) VALUES
      ('TEST_CREDIT','Crédito sintético de prueba','CREDIT','ADJUSTMENT','ENABLED',false),
      ('TEST_DEBIT','Débito sintético de prueba','DEBIT','ADJUSTMENT','ENABLED',false)
      ON CONFLICT (code) DO NOTHING`);
  } finally { await owner.end(); }

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);

  async function fixture(label: string) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `MOV ${label}` });
      fixtures.push(f);
      await client.query(`UPDATE organizations SET tax_id_type='RNC', tax_id=$2 WHERE id=$1`, [f.tenantId, TEST_RNC]);
      await client.query(`INSERT INTO subscriptions (tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      await withTenant(f.tenantId, c => selectSimulation(c, f.tenantId, { plan: 'ENTERPRISE', cycle: 'MONTHLY',
        status: 'ACTIVE', usage: { users: 0, clients: 0, loans: 0, branches: 0, loanProducts: 0 } }));
    } finally { client.release(); }
    const installationId = (await pool.query<{ id: string }>('SELECT platform_installation_id_161() AS id')).rows[0]!.id;
    const document = authorizationDocument({ tenantId: f.tenantId, installationId, signer, legalId: { type: 'RNC', number: TEST_RNC } });
    await importVerifiedAuthorization({ tenantId: f.tenantId, verified: verifyEnvelope(signEnvelope(document, signer)),
      via: 'ON_PREMISES_IMPORT', importedBy: 'operator:test', url: ownerUrl });
    await grantPlatformEligibility(f.tenantId, ownerUrl);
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
  async function customer(f: Fixture, first: string, last: string, assignedTo: string | null = null) {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
      VALUES ($1,$2,$6,$7,'8095550199',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5,$8)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, first, last, assignedTo]);
    return id;
  }

  // ===================== Datos: empresa A con dos productos, empresa B aparte =====================
  const f = await fixture('A');
  const g = await fixture('B');
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor');
  for (const actor of [f.ownerId, approver, manager]) {
    await call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const gApprover = await member(g, 'aprobador-b');
  for (const actor of [g.ownerId, gApprover]) {
    await call(g, () => identity.submitDeclaration(req(g, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const setup = await pool.connect();
  try {
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await makeBusinessOfficer(setup, { tenantId: f.tenantId, userId: f.officerId, assignedBy: f.ownerId });
  } finally { setup.release(); }

  const todayOf = async (fx: Fixture) => (await sql(fx, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [fx.tenantId])).rows[0].d as string;
  const today = await todayOf(f);
  const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  async function product(fx: Fixture, code: string, name: string) {
    return await call(fx, () => accounts.createProduct(req(fx, fx.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name, changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as { id: string };
  }
  async function open(fx: Fixture, requester: string, decider: string, productId: string, clientId: string) {
    const requested = (await call(fx, () => accounts.requestAccount(req(fx, requester,
      { productId, clientId, idempotencyKey: randomUUID() }))) as { body: { id: string; version: number } }).body;
    const active = await call(fx, () => accounts.approveAccount(req(fx, decider, { version: requested.version, reason: 'Aprobada' },
      { accountId: requested.id }))) as { id: string; status: string; accountNumber: string };
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id, number: active.accountNumber };
  }
  const post = (fx: Fixture, accountId: string, type: 'TEST_CREDIT' | 'TEST_DEBIT', amount: string) =>
    withBranch(fx, () => withTenant(fx.tenantId, c => ledger.postMovement(c, {
      tenantId: fx.tenantId, accountId, movementType: type, direction: type === 'TEST_CREDIT' ? 'CREDIT' : 'DEBIT', amount,
      currency: 'DOP', operationalDate: today, actorId: fx.ownerId, sourceModule: 'tests', sourceType: 'movements_fixture',
      idempotencyKey: randomUUID()
    })));

  const basic = await product(f, 'AHO-MOV', 'Ahorro movimientos');
  const plus = await product(f, 'AHO-MOV2', 'Ahorro plus movimientos');
  const ana = await customer(f, 'Ana', 'Cartera', f.officerId);
  const beto = await customer(f, 'Beto', 'Fuera');
  const dora = await customer(f, 'Dora', 'Hoy');
  const accountA = await open(f, manager, approver, basic.id, ana);
  const accountB = await open(f, manager, approver, plus.id, beto);
  const accountD = await open(f, manager, approver, basic.id, dora);
  const gProduct = await product(g, 'AHO-OTRA', 'Ahorro otra empresa');
  const gAccount = await open(g, g.ownerId, gApprover, gProduct.id, await customer(g, 'Ernesto', 'Ajeno'));

  // ===================== Servidor HTTP con el router real de Cuentas =====================
  const everywhere = { ...f.branchContext, canViewAll: true };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: unknown }> = {
    reporter: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export', 'clients.view'], branchContext: everywhere },
    noNames: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export'], branchContext: everywhere },
    viewOnly: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view'], branchContext: everywhere },
    exportOnly: { tenantId: f.tenantId, userId: manager, permissions: ['reports.export'], branchContext: everywhere },
    portfolio: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounts.view', 'reports.export', 'clients.view', 'portfolio.assigned'], branchContext: everywhere },
    otherTenant: { tenantId: g.tenantId, userId: g.ownerId, permissions: ['*'], branchContext: { ...g.branchContext, canViewAll: true } },
    oneBranch: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export'],
      branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId, canViewAll: false } }
  };
  const app = express();
  app.use(express.json());
  app.use((request, _res, next) => {
    const actor = actors[String(request.get('x-test-actor'))]!;
    Object.assign(request, { auth: { ...actor, membershipId: randomUUID(), role: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleCode: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM' }, branchContext: actor.branchContext });
    runWithBranchContext(actor.branchContext as never, next);
  });
  app.use('/api', accountsRouter);
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const get = async (actor: string, path: string) => {
    const response = await fetch(`${base}${path}`, { headers: { 'x-test-actor': actor } });
    const text = await response.text();
    return { status: response.status, text, type: response.headers.get('content-type') ?? '',
      disposition: response.headers.get('content-disposition') ?? '', json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  const query = (from: string, to: string, extra = '') => `?from=${from}&to=${to}${extra}`;
  const parse = (csv: string) => csv.replace(/^﻿/, '').trim().split('\n').map(line => line.split(';').map(cell => JSON.parse(cell) as string));
  const exportAudits = async () => (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'
    AND metadata->>'report'='ACCOUNT_MOVEMENTS' ORDER BY created_at`, [f.tenantId])).rows as Array<{ metadata: any }>;

  await t.test('movimientos de hoy del motor real: resumen por tipo, neto y saldo inicial + neto = final', async () => {
    await post(f, accountD.id, 'TEST_CREDIT', '250.00');
    await post(f, accountD.id, 'TEST_DEBIT', '50.00');
    await post(g, gAccount.id, 'TEST_CREDIT', '999.99');
    const summary = await get('reporter', `/accounts/movements/summary${query(today, today)}`);
    assert.equal(summary.status, 200);
    assert.deepEqual(summary.json.totals, [{ currency: 'DOP', movements: 2, credits: '250.00', debits: '50.00', net: '200.00',
      accounts: 3, openingBalance: '0.00', closingBalance: '200.00' }]);
    assert.deepEqual(summary.json.groups.map((item: any) => [item.group, item.count, item.credits, item.debits]),
      [['OTHER:TEST_CREDIT', 1, '250.00', '0.00'], ['OTHER:TEST_DEBIT', 1, '0.00', '50.00']]);
    const other = await get('otherTenant', `/accounts/movements/summary${query(today, today)}`);
    assert.equal(other.json.totals[0].credits, '999.99');
    assert.equal(other.json.totals[0].movements, 1);
  });

  await t.test('R2.1 concentración usa saldo contable, titular principal y alcance de cartera', async () => {
    const { readDepositConcentration } = await import('../src/modules/reports/report-savings-source.js');
    const filters = { from: today, to: today, operationalDate: today, status: '', search: '', userId: '',
      assignedOnly: false, currentUserId: f.ownerId, productId: '', clientId: '', branchId: f.branchId };
    const read = (fx: Fixture, filter: typeof filters) => withBranch(fx, () =>
      withTenant(fx.tenantId, c => readDepositConcentration(c, fx.tenantId, filter, 1, 10)));
    const main = await read(f, filters);
    assert.equal(main.total, 1);
    assert.deepEqual(main.rows, [{ clientId: dora, holder: 'Dora Hoy', currency: 'DOP', accounts: 1, balance: '200.00', share: '100.00' }]);
    assert.equal((await read(f, { ...filters, assignedOnly: true, currentUserId: f.officerId })).total, 0);
    const other = await read(g, { ...filters, branchId: g.branchId, currentUserId: g.ownerId });
    assert.equal(other.rows[0]?.balance, '999.99');
    assert.equal(other.rows.some(row => row.clientId === dora), false);
  });

  await t.test('detalle: paginación y filtros en PostgreSQL, alcance, CSV sin fórmulas y ninguna escritura', async () => {
    const fingerprint = async () => (await sql(f, `SELECT
        (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1) AS movements,
        (SELECT coalesce(sum(version),0) FROM customer_accounts WHERE tenant_id=$1) AS accounts,
        (SELECT count(*) FROM accounting_journal_entries WHERE tenant_id=$1) AS entries,
        (SELECT count(*) FROM cash_movements WHERE tenant_id=$1) AS cash,
        (SELECT count(*) FROM audit_logs WHERE tenant_id=$1) AS audits`, [f.tenantId])).rows[0];
    const before = await fingerprint();
    const page1 = (await get('viewOnly', `/accounts/movements/detail${query(today, today, '&pageSize=1')}`)).json;
    assert.deepEqual([page1.total, page1.items.length, page1.holderNamesIncluded], [2, 1, false]);
    assert.equal(page1.items[0].holderName, null);
    const page2 = (await get('reporter', `/accounts/movements/detail${query(today, today, '&pageSize=1&page=2')}`)).json;
    assert.deepEqual([page2.items[0].accountNumber, page2.items[0].holderName, page2.items[0].direction, page2.items[0].balanceAfter],
      [accountD.number, 'Dora Hoy', 'DEBIT', '200.00']);
    assert.notEqual(page1.items[0].id, page2.items[0].id);
    const debit = (await get('reporter', `/accounts/movements/detail${query(today, today, '&type=TEST_DEBIT')}`)).json;
    assert.deepEqual(debit.items.map((item: any) => [item.amount, item.balanceAfter, item.state]), [['50.00', '200.00', 'ORIGINAL']]);
    for (const [extra, total] of [[`&account=${accountD.number}`, 2], [`&account=${accountA.number}`, 0], ['&currency=USD', 0],
      ['&currency=DOP', 2], [`&productId=${plus.id}`, 0], [`&branchId=${f.branchId}`, 2], ['&state=CORRECTION', 0]] as const) {
      assert.equal((await get('reporter', `/accounts/movements/detail${query(today, today, extra)}`)).json.total, total, extra);
    }
    assert.equal((await get('oneBranch', `/accounts/movements/detail${query(today, today, `&branchId=${randomUUID()}`)}`)).status, 403);
    assert.equal((await get('oneBranch', `/accounts/movements/detail${query(today, today, `&branchId=${f.branchId}`)}`)).json.total, 2);
    for (const extra of ['&account=1;DROP', '&currency=dop', '&type=bad', '&state=OTHER', '&pageSize=101', '&page=0']) {
      assert.equal((await get('reporter', `/accounts/movements/detail${query(today, today, extra)}`)).status, 400, extra);
    }
    assert.equal((await get('exportOnly', `/accounts/movements/detail${query(today, today)}`)).status, 403);
    const other = (await get('otherTenant', `/accounts/movements/detail${query(today, today)}`)).json;
    assert.deepEqual(other.items.map((item: any) => item.accountNumber), [gAccount.number]);
    assert.deepEqual(await fingerprint(), before, 'consultar no escribe nada');

    // Un nombre que empieza como fórmula sale neutralizado en el archivo.
    await sql(f, `UPDATE clients SET first_name='=SUM(A1)' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, dora]);
    const file = parse((await get('reporter', `/accounts/movements/export${query(today, today)}`)).text).slice(1);
    assert.ok(file.every(row => row[3] === `'=SUM(A1) Hoy`), JSON.stringify(file.map(row => row[3])));
    await sql(f, `UPDATE clients SET first_name='Dora' WHERE tenant_id=$1 AND id=$2`, [f.tenantId, dora]);
    const after = await fingerprint();
    assert.deepEqual({ ...after, audits: before.audits }, before, 'exportar solo añade su bitácora');
    assert.equal(Number(after.audits), Number(before.audits) + 1, 'la descarga queda registrada');
  });

  await t.test('período inválido, permisos y otra empresa', async () => {
    for (const [path, code] of [[query(day(1), day(1)), 'ACCOUNT_MOVEMENTS_PERIOD_FUTURE'],
      [query(today, day(-1)), 'ACCOUNT_MOVEMENTS_PERIOD_INVALID'], [query(day(-366), today), 'ACCOUNT_MOVEMENTS_PERIOD_TOO_LONG']] as const) {
      const response = await get('reporter', `/accounts/movements/summary${path}`);
      assert.equal(response.status, 422, path);
      assert.equal(response.json.code, code);
    }
    assert.equal((await get('reporter', `/accounts/movements/summary${query(day(-365), today)}`)).status, 200);
    assert.equal((await get('reporter', '/accounts/movements/summary?from=2026-01-01')).status, 400);
    assert.equal((await get('reporter', `/accounts/movements/summary${query(today, today, '&status=ACTIVE')}`)).status, 400);
    assert.equal((await get('exportOnly', `/accounts/movements/summary${query(today, today)}`)).status, 403);
    assert.equal((await get('viewOnly', `/accounts/movements/export${query(today, today)}`)).status, 403);
    assert.equal((await get('exportOnly', `/accounts/movements/export${query(today, today)}`)).status, 403);
    assert.equal((await exportAudits()).length, 1, 'solo la descarga de la prueba anterior');
  });

  await t.test('historia: cada movimiento en su fecha, reversos como evento propio, CSV y cartera', { skip: !adminUrl }, async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      await admin.query(`UPDATE customer_accounts SET activated_at = now() - interval '100 days' WHERE tenant_id=$1 AND id = ANY($2)`,
        [f.tenantId, [accountA.id, accountB.id]]);
      let voucher = 0;
      const move = async (accountId: string, type: string, direction: 'CREDIT' | 'DEBIT', amount: string, offset: number,
        extra: { reversalOf?: string; autoDebit?: boolean; note?: string } = {}) => {
        voucher += 1;
        const refs = [{ kind: 'ACCOUNT_VOUCHER', reference: `MOV-T-${String(voucher).padStart(4, '0')}` },
          ...(extra.autoDebit ? [{ kind: 'AUTODEBIT_MANDATE', reference: 'MAN-1' }, { kind: 'LOAN_NUMBER', reference: 'PRE-2026-000001' }] : [])];
        return (await admin.query<{ id: string }>(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence,
            movement_type, direction, amount, currency, operational_date, created_by, source_module, source_type,
            idempotency_key, request_fingerprint, reversal_of, document_references, description)
          VALUES ($1, $2, (SELECT coalesce(max(sequence), 0) + 1 FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2),
            $3, $4, $5, 'DOP', $6::date, $7, 'tests', 'movements_history', gen_random_uuid(), repeat('a', 64), $8, $9::jsonb, $10)
          RETURNING id`, [f.tenantId, accountId, type, direction, amount, day(offset), f.ownerId, extra.reversalOf ?? null,
          JSON.stringify(refs), extra.note ?? null])).rows[0]!.id;
      };
      // Cuenta A (cartera del oficial): 1000 antes del período; en él 500, −200, +300 y 12.34; el reverso del 500, después.
      await move(accountA.id, 'CASH_DEPOSIT', 'CREDIT', '1000.00', -60);
      const d1 = await move(accountA.id, 'CASH_DEPOSIT', 'CREDIT', '500.00', -30);
      await move(accountA.id, 'CASH_WITHDRAWAL', 'DEBIT', '200.00', -20, { note: 'nota interna reservada' });
      await move(accountA.id, 'TRANSFER_IN', 'CREDIT', '300.00', -15);
      await move(accountA.id, 'INTEREST_CREDIT', 'CREDIT', '12.34', -11);
      await move(accountA.id, 'CASH_DEPOSIT', 'DEBIT', '500.00', -5, { reversalOf: d1 });
      // Cuenta B: el depósito de 800 es anterior al período y su reverso cae dentro.
      await move(accountB.id, 'CASH_DEPOSIT', 'CREDIT', '1000.00', -60);
      const d2 = await move(accountB.id, 'CASH_DEPOSIT', 'CREDIT', '800.00', -50);
      await move(accountB.id, 'TRANSFER_OUT', 'DEBIT', '50.00', -41);
      await move(accountB.id, 'LOAN_PAYMENT', 'DEBIT', '100.00', -40);
      await move(accountB.id, 'CASH_DEPOSIT', 'DEBIT', '800.00', -25, { reversalOf: d2 });
      await move(accountB.id, 'LOAN_PAYMENT', 'DEBIT', '150.00', -12, { autoDebit: true });
      // 188: comisión cobrada y su devolución aprobada, como las registra el servicio de comisiones.
      const fee = await move(accountA.id, 'FEE_DEBIT', 'DEBIT', '25.00', -9);
      await move(accountA.id, 'FEE_DEBIT', 'CREDIT', '25.00', -8, { reversalOf: fee });
      await move(accountA.id, 'FEE_DEBIT', 'DEBIT', '25.00', -7);
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }

    const period = query(day(-40), day(-11));
    const summary = (await get('reporter', `/accounts/movements/summary${period}`)).json;
    assert.deepEqual(summary.totals, [{ currency: 'DOP', movements: 7, credits: '812.34', debits: '1250.00', net: '-437.66',
      accounts: 2, openingBalance: '2750.00', closingBalance: '2312.34' }]);
    assert.deepEqual(summary.groups.map((item: any) => [item.group, item.concept, item.count, item.credits, item.debits, item.reversal]), [
      ['DEPOSIT', 'Depósito en efectivo', 1, '500.00', '0.00', false],
      ['DEPOSIT_REVERSAL', 'Reverso de depósito', 1, '0.00', '800.00', true],
      ['WITHDRAWAL', 'Retiro en efectivo', 1, '0.00', '200.00', false],
      ['TRANSFER_IN', 'Transferencia recibida', 1, '300.00', '0.00', false],
      ['LOAN_PAYMENT', 'Pago de préstamo', 1, '0.00', '100.00', false],
      ['LOAN_PAYMENT:AUTO', 'Débito automático de cuota', 1, '0.00', '150.00', false],
      ['INTEREST_CREDIT', 'Intereses acreditados', 1, '12.34', '0.00', false]]);

    // El mes anterior no cambia por un reverso posterior: su depósito de 800 sigue ahí.
    const before = (await get('reporter', `/accounts/movements/summary${query(day(-60), day(-41))}`)).json;
    assert.deepEqual(before.groups.map((item: any) => [item.group, item.count, item.credits, item.debits]),
      [['DEPOSIT', 3, '2800.00', '0.00'], ['TRANSFER_OUT', 1, '0.00', '50.00']]);
    assert.equal(before.totals[0].closingBalance, summary.totals[0].openingBalance);

    const byProduct = (await get('reporter', `/accounts/movements/summary${period}&productId=${plus.id}`)).json;
    assert.deepEqual([byProduct.totals[0].movements, byProduct.totals[0].net, byProduct.totals[0].accounts], [3, '-1050.00', 1]);
    const scoped = (await get('portfolio', `/accounts/movements/summary${period}`)).json;
    assert.deepEqual([scoped.totals[0].movements, scoped.totals[0].credits, scoped.totals[0].debits, scoped.totals[0].accounts],
      [4, '812.34', '200.00', 1]);

    const file = await get('reporter', `/accounts/movements/export${period}`);
    assert.equal(file.status, 200);
    assert.match(file.type, /text\/csv/);
    assert.match(file.disposition, /movimientos-cuentas\.csv/);
    const [header, ...rows] = parse(file.text);
    assert.deepEqual(header, ['Fecha operativa', 'Registrado', 'Cuenta', 'Titular', 'Producto', 'Sucursal', 'Movimiento', 'Entrada',
      'Salida', 'Moneda', 'Saldo posterior', 'Comprobante', 'Operación de caja', 'Cuenta contraparte', 'Préstamo',
      'Corrige comprobante', 'Corrige fecha', 'Estado', 'Revertido por', 'Revertido el', 'Cierre de cuenta']);
    const pick = (row: string[]) => [row[0], row[2], row[3], row[6], row[7], row[8], row[10], row[15], row[16]];
    assert.deepEqual(rows.map(pick), [
      [day(-40), accountB.number, 'Beto Fuera', 'Pago de préstamo', '', '100.00', '1650.00', '', ''],
      [day(-30), accountA.number, 'Ana Cartera', 'Depósito en efectivo', '500.00', '', '1500.00', '', ''],
      [day(-25), accountB.number, 'Beto Fuera', 'Reverso de depósito', '', '800.00', '850.00', 'MOV-T-0008', day(-50)],
      [day(-20), accountA.number, 'Ana Cartera', 'Retiro en efectivo', '', '200.00', '1300.00', '', ''],
      [day(-15), accountA.number, 'Ana Cartera', 'Transferencia recibida', '300.00', '', '1600.00', '', ''],
      [day(-12), accountB.number, 'Beto Fuera', 'Débito automático de cuota', '', '150.00', '700.00', '', ''],
      [day(-11), accountA.number, 'Ana Cartera', 'Intereses acreditados', '12.34', '', '1612.34', '', '']]);
    assert.equal(rows[5]![14], 'PRE-2026-000001');
    // Estado: el depósito de 500 se revirtió después del período (sigue contando en su fecha); el reverso del 800 es corrección.
    assert.deepEqual(rows.map(row => [row[17], row[18], row[19]]), [
      ['Original', '', ''], ['Revertido', 'MOV-T-0006', day(-5)], ['Corrección', '', ''], ['Original', '', ''],
      ['Original', '', ''], ['Original', '', ''], ['Original', '', '']]);
    assert.ok(rows.every(row => row[20] === ''));
    assert.doesNotMatch(file.text, /nota interna reservada/);
    const noNames = parse((await get('noNames', `/accounts/movements/export${period}`)).text).slice(1);
    assert.ok(noNames.every(row => row[3] === ''));
    assert.deepEqual(parse((await get('portfolio', `/accounts/movements/export${period}`)).text).slice(1).map(row => row[2]),
      [accountA.number, accountA.number, accountA.number, accountA.number]);
    const logged = (await exportAudits()).slice(1);
    assert.deepEqual(logged.map(item => [item.metadata.rows, item.metadata.holderNamesIncluded]), [[7, true], [7, false], [4, true]]);
    assert.deepEqual(logged[0]!.metadata.filters, { from: day(-40), to: day(-11), productId: null, branchId: null, account: null,
      currency: null, type: null, state: null });

    // Detalle paginado: mismas filas y saldos que el archivo; los filtros de movimiento no cambian el saldo de una fila.
    const detail = (await get('reporter', `/accounts/movements/detail${period}&pageSize=3`)).json;
    assert.deepEqual([detail.total, detail.items.length, detail.page], [7, 3, 1]);
    const page3 = (await get('reporter', `/accounts/movements/detail${period}&pageSize=3&page=3`)).json;
    assert.deepEqual(page3.items.map((item: any) => [item.operationalDate, item.balanceAfter]), [[day(-11), '1612.34']]);
    const reversed = (await get('reporter', `/accounts/movements/detail${period}&state=REVERSED`)).json;
    assert.deepEqual(reversed.items.map((item: any) => [item.kind, item.balanceAfter, item.reversedByVoucher, item.reversedOn]),
      [['DEPOSIT', '1500.00', 'MOV-T-0006', day(-5)]]);
    const corrections = (await get('reporter', `/accounts/movements/detail${period}&state=CORRECTION`)).json;
    assert.deepEqual(corrections.items.map((item: any) => [item.kind, item.correctsVoucher, item.correctsDate, item.balanceAfter]),
      [['DEPOSIT_REVERSAL', 'MOV-T-0008', day(-50), '850.00']]);
    const loans = (await get('reporter', `/accounts/movements/detail${period}&type=LOAN_PAYMENT`)).json;
    assert.deepEqual(loans.items.map((item: any) => [item.concept, item.balanceAfter, item.loan]),
      [['Pago de préstamo', '1650.00', null], ['Débito automático de cuota', '700.00', 'PRE-2026-000001']]);
    const byAccount = (await get('reporter', `/accounts/movements/detail${period}&account=${accountB.number.toLowerCase()}`)).json;
    assert.equal(byAccount.total, 3);
    const filteredFile = parse((await get('reporter', `/accounts/movements/export${period}&state=CORRECTION`)).text).slice(1);
    assert.deepEqual(filteredFile.map(row => [row[6], row[17]]), [['Reverso de depósito', 'Corrección']]);
    const filteredAudit = (await exportAudits()).at(-1)!.metadata;
    assert.deepEqual([filteredAudit.rows, filteredAudit.filters.state], [1, 'CORRECTION']);
    // El resumen solo admite filtros de cuenta: el tipo y el estado no pueden romper inicial + neto = final.
    assert.equal((await get('reporter', `/accounts/movements/summary${period}&state=REVERSED`)).status, 400);
    const scopedDetail = (await get('portfolio', `/accounts/movements/detail${period}`)).json;
    assert.ok(scopedDetail.items.every((item: any) => item.accountNumber === accountA.number));
    assert.equal(scopedDetail.total, 4);
  });

  await t.test('comisiones y devoluciones: tipos propios en resumen, detalle y archivo', { skip: !adminUrl }, async () => {
    const fees = query(day(-9), day(-7));
    const summary = (await get('reporter', `/accounts/movements/summary${fees}`)).json;
    assert.deepEqual(summary.groups.map((item: any) => [item.group, item.concept, item.count, item.credits, item.debits, item.reversal]), [
      ['FEE_CHARGE', 'Comisión de mantenimiento', 2, '0.00', '50.00', false],
      ['FEE_REFUND', 'Devolución de comisión', 1, '25.00', '0.00', true]]);
    assert.equal(summary.totals[0].net, '-25.00');
    const detail = (await get('reporter', `/accounts/movements/detail${fees}&type=FEE_DEBIT`)).json;
    assert.deepEqual(detail.items.map((item: any) => [item.kind, item.state, item.balanceAfter]), [
      ['FEE_CHARGE', 'REVERSED', '1587.34'], ['FEE_REFUND', 'CORRECTION', '1612.34'], ['FEE_CHARGE', 'ORIGINAL', '1587.34']]);
  });

  await t.test('archivo por encima del tope: 422 sin archivo ni bitácora', { skip: !adminUrl }, async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      await admin.query(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence, movement_type, direction, amount,
          currency, operational_date, created_by, source_module, source_type, idempotency_key, request_fingerprint)
        SELECT $1, $2, 100 + n, 'TEST_CREDIT', 'CREDIT', 1.00, 'DOP', $3::date, $4, 'tests', 'movements_volume', gen_random_uuid(), repeat('a', 64)
          FROM generate_series(1, 10001) n`, [f.tenantId, accountA.id, day(-80), f.ownerId]);
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }
    const audits = (await exportAudits()).length;
    const big = await get('reporter', `/accounts/movements/export${query(day(-80), day(-80))}`);
    assert.equal(big.status, 422);
    assert.equal(big.json.code, 'ACCOUNT_MOVEMENTS_EXPORT_TOO_LARGE');
    assert.equal((await exportAudits()).length, audits);
    const summary = (await get('reporter', `/accounts/movements/summary${query(day(-80), day(-80))}`)).json;
    assert.deepEqual([summary.totals[0].movements, summary.totals[0].credits], [10001, '10001.00']);
  });
});
