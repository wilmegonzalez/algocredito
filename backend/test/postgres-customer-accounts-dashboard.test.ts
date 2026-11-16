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
 * Panel de Cuentas de ahorro (2026-11-13): indicadores y series agregados en PostgreSQL. HTTP real sobre el router de
 * Cuentas, PostgreSQL desechable y, con el arnés de seguridad, el rol runtime sin BYPASSRLS. La historia con fechas
 * pasadas la escribe el superusuario del clúster desechable (`SECURITY_SWEEP_ADMIN_URL`); sin él esas pruebas se omiten.
 *
 * Los movimientos de hoy se crean con el motor real del subledger (postMovement) y tipos TEST_*. La historia con fechas
 * pasadas (depósitos, retiros, transferencias, pagos, intereses y reversos en otro mes) la escribe el superusuario del
 * clúster desechable con `session_replication_role = replica`, como la suite de inactividad; sin
 * `SECURITY_SWEEP_ADMIN_URL` esa parte se omite. Todo lo que se consulta corre como runtime.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-dashboard-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-accounts-dashboard');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';
const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;

test('PostgreSQL: panel de Cuentas de ahorro', { skip: !enabled }, async (t) => {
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
      f = await seedCashTenant(client, { label: `DASH ${label}` });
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

  const basic = await product(f, 'AHO-DSH', 'Ahorro movimientos');
  const plus = await product(f, 'AHO-DSH2', 'Ahorro plus movimientos');
  const ana = await customer(f, 'Ana', 'Cartera', f.officerId);
  const beto = await customer(f, 'Beto', 'Fuera');
  const dora = await customer(f, 'Dora', 'Hoy');
  const accountA = await open(f, manager, approver, basic.id, ana);
  const accountB = await open(f, manager, approver, plus.id, beto);
  const accountD = await open(f, manager, approver, basic.id, dora);
  const gProduct = await product(g, 'AHO-DSHB', 'Ahorro otra empresa');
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


  const dash = (actor: string, from: string, to: string, extra = '') => get(actor, `/accounts/dashboard?from=${from}&to=${to}${extra}`);
  const fingerprint = async () => (await sql(f, `SELECT
      (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1) AS movements,
      (SELECT coalesce(sum(version),0) FROM customer_accounts WHERE tenant_id=$1) AS accounts,
      (SELECT count(*) FROM accounting_journal_entries WHERE tenant_id=$1) AS entries,
      (SELECT count(*) FROM cash_movements WHERE tenant_id=$1) AS cash,
      (SELECT count(*) FROM audit_logs WHERE tenant_id=$1) AS audits`, [f.tenantId])).rows[0];
  const cent = (value: string) => Math.round(Number(value) * 100);
  const balanceBySql = async (to: string, accountIds?: string[]) => (await sql(f,
    `SELECT COALESCE(sum(customer_account_ledger_balance_162($1, a.id, $2::date)),0)::numeric(20,2)::text AS b FROM customer_accounts a
      WHERE a.tenant_id=$1 AND a.activated_at IS NOT NULL ${accountIds ? 'AND a.id = ANY($3)' : ''}`,
    accountIds ? [f.tenantId, to, accountIds] : [f.tenantId, to])).rows[0].b as string;

  await t.test('validaciones, permisos y empresa sin datos', async () => {
    for (const [path, code] of [[`?from=${day(1)}&to=${day(1)}`, 'ACCOUNT_DASHBOARD_PERIOD_FUTURE'],
      [`?from=${today}&to=${day(-1)}`, 'ACCOUNT_DASHBOARD_PERIOD_INVALID'], [`?from=${day(-366)}&to=${today}`, 'ACCOUNT_DASHBOARD_PERIOD_TOO_LONG']] as const) {
      const response = await get('reporter', `/accounts/dashboard${path}`);
      assert.equal(response.status, 422, path); assert.equal(response.json.code, code);
    }
    for (const extra of ['&currency=dop', '&productId=x', '&branchId=1', '&other=1', '&account=1']) {
      assert.equal((await dash('reporter', today, today, extra)).status, 400, extra);
    }
    assert.equal((await get('reporter', '/accounts/dashboard')).status, 400);
    assert.equal((await dash('exportOnly', today, today)).status, 403, 'sin accounts.view no hay panel');
    assert.equal((await dash('oneBranch', today, today, `&branchId=${randomUUID()}`)).status, 403);
    assert.equal((await dash('oneBranch', today, today, `&branchId=${f.branchId}`)).status, 200);
    const other = (await dash('otherTenant', today, today)).json;
    assert.deepEqual(other.blocks.map((b: any) => b.accounts.total), [1], 'solo su empresa');
  });

  await t.test('historia: saldos a una fecha, movimientos del período, reversos, transferencias y puente exacto', { skip: !adminUrl }, async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      await admin.query(`UPDATE customer_accounts SET activated_at = now() - interval '100 days' WHERE tenant_id=$1 AND id = ANY($2)`,
        [f.tenantId, [accountA.id, accountB.id]]);
      const move = async (accountId: string, type: string, direction: 'CREDIT' | 'DEBIT', amount: string, offset: number, reversalOf?: string) =>
        (await admin.query<{ id: string }>(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence,
            movement_type, direction, amount, currency, operational_date, created_by, source_module, source_type,
            idempotency_key, request_fingerprint, reversal_of, document_references)
          VALUES ($1, $2, (SELECT coalesce(max(sequence), 0) + 1 FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2),
            $3, $4, $5, 'DOP', $6::date, $7, 'tests', 'dashboard_history', gen_random_uuid(), repeat('a', 64), $8, '[]'::jsonb)
          RETURNING id`, [f.tenantId, accountId, type, direction, amount, day(offset), f.ownerId, reversalOf ?? null])).rows[0]!.id;
      await move(accountA.id, 'CASH_DEPOSIT', 'CREDIT', '1000.00', -60);
      const d1 = await move(accountA.id, 'CASH_DEPOSIT', 'CREDIT', '500.00', -30);
      await move(accountA.id, 'CASH_WITHDRAWAL', 'DEBIT', '200.00', -20);
      await move(accountA.id, 'TRANSFER_IN', 'CREDIT', '300.00', -15);
      await move(accountA.id, 'INTEREST_CREDIT', 'CREDIT', '12.34', -11);
      const fee1 = await move(accountA.id, 'FEE_DEBIT', 'DEBIT', '25.00', -9);
      await move(accountA.id, 'FEE_DEBIT', 'CREDIT', '25.00', -8, fee1);
      await move(accountA.id, 'FEE_DEBIT', 'DEBIT', '25.00', -7);
      await move(accountA.id, 'CASH_DEPOSIT', 'DEBIT', '500.00', -5, d1);
      await move(accountB.id, 'CASH_DEPOSIT', 'CREDIT', '1000.00', -60);
      const d2 = await move(accountB.id, 'CASH_DEPOSIT', 'CREDIT', '800.00', -50);
      await move(accountB.id, 'TRANSFER_OUT', 'DEBIT', '50.00', -41);
      await move(accountB.id, 'LOAN_PAYMENT', 'DEBIT', '100.00', -40);
      await move(accountB.id, 'CHECK_DEPOSIT', 'CREDIT', '200.00', -18);
      await move(accountB.id, 'CASH_DEPOSIT', 'DEBIT', '800.00', -25, d2);
      await move(accountB.id, 'LOAN_PAYMENT', 'DEBIT', '150.00', -12);
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }

    const before = await fingerprint();
    const first = await dash('reporter', day(-40), day(-11));
    assert.equal(first.status, 200);
    const d = first.json;
    assert.equal(d.bucket, 'day'); assert.deepEqual(d.currencies, ['DOP']);
    const block = d.blocks[0];
    // Saldo a una fecha: inicial (al cierre del día anterior) y final (al corte), idénticos a la función canónica 162.
    assert.deepEqual(block.balance, { opening: '2750.00', closing: '2512.34', change: '-237.66' });
    assert.equal(block.balance.opening, await balanceBySql(day(-41)));
    assert.equal(block.balance.closing, await balanceBySql(day(-11)));
    // Captación: depósitos originales de efectivo/cheque; el reverso (800) y las transferencias NO se mezclan con ellos.
    assert.deepEqual(block.period, { deposits: '700.00', depositReversals: '800.00', withdrawals: '200.00', withdrawalReversals: '0.00', netCapture: '-300.00' });
    assert.equal(block.interest.netCredited, '12.34'); assert.equal(block.interest.credited, '12.34');
    assert.deepEqual(block.fees, { charged: '0.00', refunded: '0.00', netCharged: '0.00' }, 'las comisiones del tramo siguiente no entran');
    // Puente exacto: saldo inicial + grupos = saldo final, sin residuo.
    assert.deepEqual(block.bridge, { opening: '2750.00', captureNet: '-300.00', transfers: '300.00', loanPayments: '-250.00',
      interest: '12.34', fees: '0.00', other: '0.00', closing: '2512.34' });
    const bridgeSum = ['opening', 'captureNet', 'transfers', 'loanPayments', 'interest', 'fees', 'other'].reduce((s, k) => s + cent(block.bridge[k]), 0);
    assert.equal(bridgeSum, cent(block.bridge.closing));
    // Cuentas: D se activó hoy (después del corte): no existe a esa fecha. Estado actual: tres activas.
    assert.equal(block.accounts.total, 2); assert.equal(block.accounts.opened, 0); assert.equal(block.accounts.active, 3);
    // Distribución por producto y sucursal a la fecha de corte.
    assert.deepEqual(block.byProduct.map((r: any) => [r.name, r.balance, r.deposits, r.withdrawals, r.netCapture]),
      [['Ahorro movimientos', '1612.34', '500.00', '200.00', '300.00'], ['Ahorro plus movimientos', '900.00', '200.00', '0.00', '-600.00']]);
    assert.deepEqual(block.byBranch.map((r: any) => [r.id, r.balance, r.accounts]), [[f.branchId, '2512.34', 2]]);
    assert.equal(block.byBranch[0].netCapture, '-300.00');
    // Serie: un tramo por día, sin huecos; el saldo final coincide con el corte y las sumas con el período.
    assert.equal(block.series.length, 30); assert.equal(block.series[0].start, day(-40)); assert.equal(block.series.at(-1).end, day(-11));
    assert.equal(block.series.at(-1).balance, '2512.34');
    assert.equal(block.series.reduce((s: number, r: any) => s + cent(r.deposits), 0), 70000);
    assert.equal(block.series.reduce((s: number, r: any) => s + cent(r.netCapture), 0), -30000);
    assert.equal(block.series.find((r: any) => r.start === day(-30)).deposits, '500.00');
    // Un reverso es evento propio en su fecha: el tramo siguiente lo refleja y el anterior no cambia.
    const next = (await dash('reporter', day(-10), day(-5))).json.blocks[0];
    assert.deepEqual(next.balance, { opening: '2512.34', closing: '1987.34', change: '-525.00' });
    assert.deepEqual(next.period, { deposits: '0.00', depositReversals: '500.00', withdrawals: '0.00', withdrawalReversals: '0.00', netCapture: '-500.00' });
    assert.deepEqual(next.fees, { charged: '50.00', refunded: '25.00', netCharged: '25.00' });
    assert.equal(next.bridge.other, '0.00'); assert.equal(next.bridge.fees, '-25.00');
    assert.deepEqual((await dash('reporter', day(-40), day(-11))).json.blocks[0].period, block.period, 'un reverso posterior no cambia el tramo anterior');
    // Filtros: producto, sucursal y moneda.
    const plusOnly = (await dash('reporter', day(-40), day(-11), `&productId=${plus.id}`)).json.blocks[0];
    assert.deepEqual(plusOnly.balance, { opening: '1750.00', closing: '900.00', change: '-850.00' });
    assert.equal(plusOnly.byProduct.length, 1);
    assert.deepEqual((await dash('reporter', day(-40), day(-11), '&currency=USD')).json.blocks, []);
    assert.equal((await dash('reporter', day(-40), day(-11), `&branchId=${f.branchId}`)).json.blocks[0].balance.closing, '2512.34');
    // Cartera asignada: solo la cuenta de la cartera del oficial.
    const portfolio = (await dash('portfolio', day(-40), day(-11))).json.blocks[0];
    assert.deepEqual([portfolio.balance.closing, portfolio.accounts.total], ['1612.34', 1]);
    assert.equal(portfolio.balance.closing, await balanceBySql(day(-11), [accountA.id]));
    // Otra empresa no ve nada de esta; consultar no escribe.
    const ajena = (await dash('otherTenant', day(-40), day(-11))).json.blocks;
    assert.deepEqual(ajena.map((b: any) => [b.balance.closing, b.accounts.total, b.byProduct.length]), [['0.00', 0, 0]], 'nada de esta empresa');
    assert.deepEqual(await fingerprint(), before, 'el panel es de solo consulta');
  });

  await t.test('hoy: cuenta nueva, movimientos fuera de los grupos de captación y operaciones pendientes aparte', async () => {
    await post(f, accountD.id, 'TEST_CREDIT', '250.00');
    await post(f, accountD.id, 'TEST_DEBIT', '50.00');
    const block = (await dash('reporter', today, today)).json.blocks[0];
    // Con la historia (superusuario del clúster desechable) A y B son anteriores a hoy y solo D es nueva; sin ella las tres son de hoy.
    const openedToday = Number((await sql(f, `SELECT count(*)::int AS n FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id
      WHERE a.tenant_id=$1 AND (a.activated_at AT TIME ZONE o.timezone)::date = $2::date`, [f.tenantId, today])).rows[0].n);
    assert.equal(block.accounts.opened, openedToday);
    assert.deepEqual(block.period, { deposits: '0.00', depositReversals: '0.00', withdrawals: '0.00', withdrawalReversals: '0.00', netCapture: '0.00' });
    assert.equal(block.bridge.other, '200.00', 'lo que no es captación, transferencia, préstamo, interés ni comisión queda en otros');
    assert.equal(block.balance.closing, await balanceBySql(today));
    assert.equal(block.series.length, 1); assert.equal(block.series[0].newAccounts, openedToday);
    assert.deepEqual(block.pending.withdrawals, { count: 0, amount: '0.00' });
    assert.deepEqual(block.pending.bankDepositsInTransit, { count: 0, amount: '0.00' });
  });

  await t.test('volumen: decenas de miles de movimientos agregados en PostgreSQL', { skip: !adminUrl }, async () => {
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    try {
      await admin.query('BEGIN');
      await admin.query('SET LOCAL session_replication_role = replica');
      await admin.query(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence, movement_type, direction, amount, currency,
          operational_date, created_by, source_module, source_type, idempotency_key, request_fingerprint, document_references)
        SELECT $1, $2, 1000 + g, 'CASH_DEPOSIT', 'CREDIT', 10.00, 'DOP', $3::date - (g % 300), $4, 'tests', 'dashboard_volume',
          gen_random_uuid(), repeat('a', 64), '[]'::jsonb FROM generate_series(1, 40000) g`, [f.tenantId, accountA.id, today, f.ownerId]);
      await admin.query('ANALYZE customer_account_movements');
      await admin.query('COMMIT');
    } catch (error) { await admin.query('ROLLBACK'); throw error; } finally { await admin.end(); }
    const started = Date.now();
    const response = await dash('reporter', day(-366), today);
    const elapsed = Date.now() - started;
    assert.equal(response.status, 422, 'el período máximo es de 366 días');
    const started2 = Date.now();
    const year = await dash('reporter', day(-300), today);
    const elapsed2 = Date.now() - started2;
    assert.equal(year.status, 200);
    assert.equal(year.json.bucket, 'month');
    const block = year.json.blocks[0];
    assert.equal(block.balance.closing, await balanceBySql(today));
    assert.ok(elapsed2 < 4000, `el panel anual tardó ${elapsed2} ms con 40 000 movimientos (${elapsed} ms la validación)`);
    assert.equal(cent(block.bridge.opening) + ['captureNet', 'transfers', 'loanPayments', 'interest', 'fees', 'other'].reduce((s, k) => s + cent(block.bridge[k]), 0), cent(block.bridge.closing));
  });
});
