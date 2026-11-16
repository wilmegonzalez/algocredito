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
 * Reporte de saldos de cuentas (2026-11-09): totales por moneda y archivo CSV del mismo conjunto filtrado que el
 * listado. Solo lectura. HTTP real sobre el router de Cuentas, PostgreSQL desechable y, con el arnés de seguridad,
 * el rol runtime sin BYPASSRLS. La conexión del dueño solo prepara lo que el runtime no puede (tipos sintéticos de
 * movimiento, importación regulatoria y la decisión de plataforma) y limpia al final.
 *
 * Los saldos se crean con el motor real del subledger (postMovement) y tipos TEST_* sin contabilidad, como la suite
 * del subledger: no hay asientos ni hechos contables ficticios. Se comparan contra las funciones canónicas de 162.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-report-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-accounts-report');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL: reporte de saldos de cuentas (totales y CSV)', { skip: !enabled }, async (t) => {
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
      f = await seedCashTenant(client, { label: `REP ${label}` });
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

  // ===================== Datos: empresa A con cuentas en varios estados, empresa B aparte =====================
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

  const today = (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  async function product(fx: Fixture, code: string, name: string) {
    return await call(fx, () => accounts.createProduct(req(fx, fx.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name, changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as { id: string };
  }
  async function open(fx: Fixture, requester: string, decider: string, productId: string, clientId: string, approve = true) {
    const requested = (await call(fx, () => accounts.requestAccount(req(fx, requester,
      { productId, clientId, idempotencyKey: randomUUID() }))) as { body: { id: string; version: number } }).body;
    if (!approve) return { id: requested.id, version: requested.version };
    const active = await call(fx, () => accounts.approveAccount(req(fx, decider, { version: requested.version, reason: 'Aprobada' },
      { accountId: requested.id }))) as { id: string; version: number; status: string };
    assert.equal(active.status, 'ACTIVE');
    return { id: active.id, version: active.version };
  }
  const credit = (fx: Fixture, accountId: string, amount: string, actor: string) =>
    withBranch(fx, () => withTenant(fx.tenantId, c => ledger.postMovement(c, {
      tenantId: fx.tenantId, accountId, movementType: 'TEST_CREDIT', direction: 'CREDIT', amount, currency: 'DOP',
      operationalDate: today, actorId: actor, sourceModule: 'tests', sourceType: 'report_fixture', idempotencyKey: randomUUID()
    })));

  const aho = await product(f, 'AHO-REP', 'Ahorro reporte');
  const plus = await product(f, 'AHO-PLUS', 'Ahorro plus');
  const ana = await customer(f, 'Ana', 'Reportada', f.officerId);
  const beto = await customer(f, 'Beto', 'Saldado');
  const carla = await customer(f, 'Carla', 'Pendiente');
  const dario = await customer(f, 'Dario', 'Cerrado');
  const one = await open(f, manager, approver, aho.id, ana);
  const two = await open(f, manager, approver, plus.id, beto);
  await open(f, manager, approver, aho.id, carla, false);
  const closing = await open(f, manager, approver, aho.id, dario);
  await credit(f, one.id, '1500.50', manager);
  await credit(f, two.id, '200.00', manager);
  await call(f, () => ledger.placeHold(req(f, manager, { amount: '100.00', reason: 'Orden de autoridad', idempotencyKey: randomUUID() },
    { accountId: one.id })));
  await call(f, () => accounts.closeAccount(req(f, manager, { version: closing.version, reason: 'Cierre a solicitud del titular' },
    { accountId: closing.id })));

  const gProduct = await product(g, 'AHO-OTRA', 'Ahorro otra empresa');
  const gClient = await customer(g, 'Ernesto', 'Ajeno');
  const gAccount = await open(g, g.ownerId, gApprover, gProduct.id, gClient);
  await credit(g, gAccount.id, '999.99', g.ownerId);

  // ===================== Servidor HTTP con el router real de Cuentas =====================
  const everywhere = { ...f.branchContext, canViewAll: true };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: unknown }> = {
    reporter: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export', 'clients.view'], branchContext: everywhere },
    noNames: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export'], branchContext: everywhere },
    viewOnly: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view'], branchContext: everywhere },
    exportOnly: { tenantId: f.tenantId, userId: manager, permissions: ['reports.export'], branchContext: everywhere },
    portfolio: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounts.view', 'reports.export', 'clients.view', 'portfolio.assigned'], branchContext: everywhere },
    otherTenant: { tenantId: g.tenantId, userId: g.ownerId, permissions: ['*'], branchContext: { ...g.branchContext, canViewAll: true } }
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
  const parse = (csv: string) => csv.replace(/^﻿/, '').split('\n').map(line => line.split(';').map(cell => JSON.parse(cell) as string));
  const canonical = async (fx: Fixture, ids: string[]) => (await sql(fx, `SELECT
      COALESCE(sum(customer_account_ledger_balance_162($1, id)),0)::numeric(20,2)::text AS ledger,
      COALESCE(sum(customer_account_held_balance_162($1, id)),0)::numeric(20,2)::text AS held
    FROM customer_accounts WHERE tenant_id=$1 AND id=ANY($2::uuid[])`, [fx.tenantId, ids])).rows[0] as { ledger: string; held: string };

  await t.test('los totales cuadran con las funciones canónicas del subledger, por moneda', async () => {
    const out = await get('reporter', '/accounts/summary');
    assert.equal(out.status, 200, out.text);
    const all = (await sql(f, 'SELECT id FROM customer_accounts WHERE tenant_id=$1', [f.tenantId])).rows.map(row => row.id as string);
    const expected = await canonical(f, all);
    assert.deepEqual(out.json.totals, [{ currency: 'DOP', accounts: 4, activeAccounts: 2, dormantAccounts: 0, ledgerBalance: expected.ledger, heldBalance: expected.held }]);
    assert.equal(expected.ledger, '1700.50');
    assert.equal(expected.held, '100.00');
  });

  await t.test('los filtros del listado se aplican igual a totales y archivo', async () => {
    const active = await get('reporter', '/accounts/summary?status=ACTIVE');
    assert.deepEqual(active.json.totals, [{ currency: 'DOP', accounts: 2, activeAccounts: 2, dormantAccounts: 0, ledgerBalance: '1700.50', heldBalance: '100.00' }]);
    const byProduct = await get('reporter', `/accounts/summary?productId=${plus.id}`);
    assert.deepEqual(byProduct.json.totals, [{ currency: 'DOP', accounts: 1, activeAccounts: 1, dormantAccounts: 0, ledgerBalance: '200.00', heldBalance: '0.00' }]);
    const bySearch = await get('reporter', '/accounts/summary?search=Reportada');
    assert.equal(bySearch.json.totals[0].accounts, 1);
    const listed = await get('reporter', '/accounts?status=ACTIVE&pageSize=100');
    assert.equal(listed.json.total, 2);
    const csv = parse((await get('reporter', '/accounts/export?status=ACTIVE')).text);
    assert.equal(csv.length - 1, listed.json.total);
    const empty = await get('reporter', `/accounts/summary?clientId=${randomUUID()}`);
    assert.deepEqual(empty.json.totals, []);
    // Paginación no aplica a un reporte: se rechaza en vez de ignorarla.
    assert.equal((await get('reporter', '/accounts/summary?page=2')).status, 400);
    assert.equal((await get('reporter', '/accounts/export?status=NOPE')).status, 400);
  });

  await t.test('el CSV trae todo el resultado con saldos canónicos, etiquetas y nombres con clients.view', async () => {
    const out = await get('reporter', '/accounts/export');
    assert.equal(out.status, 200, out.text);
    assert.match(out.type, /text\/csv/);
    assert.match(out.disposition, /attachment; filename="saldos-cuentas\.csv"/);
    const [header, ...rows] = parse(out.text);
    assert.deepEqual(header, ['Número', 'Titular', 'Producto', 'Sucursal', 'Estado', 'Restricción', 'Moneda', 'Saldo contable',
      'Retenido', 'Disponible', 'Activada', 'Cerrada', 'Última actividad del titular', 'Inactividad']);
    assert.equal(rows.length, 4);
    const ana = rows.find(row => row[1] === 'Ana Reportada')!;
    assert.deepEqual([ana[2], ana[4], ana[5], ana[6], ana[7], ana[8], ana[9]],
      ['Ahorro reporte', 'Activa', 'Sin restricción', 'DOP', '1500.50', '100.00', '1400.50']);
    const pending = rows.find(row => row[1] === 'Carla Pendiente')!;
    assert.deepEqual([pending[0], pending[4], pending[7], pending[9]], ['Sin número', 'Pendiente de aprobación', '0.00', '']);
    const closed = rows.find(row => row[1] === 'Dario Cerrado')!;
    assert.deepEqual([closed[4], closed[9]], ['Cerrada', '']);
    assert.ok(closed[11], 'la fecha de cierre sale en el archivo');
    // Nunca sale el documento de identidad ni códigos internos.
    assert.doesNotMatch(out.text, /PENDING_APPROVAL|ACTIVE|NO_DEBITS|8095550199/);
    const audit = (await sql(f, `SELECT action, metadata FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'
      AND metadata->>'report'='ACCOUNT_BALANCES' ORDER BY created_at DESC LIMIT 1`, [f.tenantId])).rows[0];
    assert.equal(audit.metadata.rows, 4);
    assert.equal(audit.metadata.holderNamesIncluded, true);
  });

  await t.test('sin clients.view el archivo conserva la forma pero no identifica al titular', async () => {
    const out = await get('noNames', '/accounts/export');
    assert.equal(out.status, 200, out.text);
    const [header, ...rows] = parse(out.text);
    assert.equal(header[1], 'Titular');
    assert.ok(rows.every(row => row[1] === ''));
    // Nombres propios de los titulares; «Pendiente de aprobación» es un estado, no un titular.
    assert.doesNotMatch(out.text, /Ana|Beto|Carla|Dario|Reportada|Saldado/);
    const audit = (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'
      AND metadata->>'report'='ACCOUNT_BALANCES' ORDER BY created_at DESC LIMIT 1`, [f.tenantId])).rows[0];
    assert.equal(audit.metadata.holderNamesIncluded, false);
  });

  await t.test('permisos: exportar exige reports.export y ver cuentas', async () => {
    assert.equal((await get('viewOnly', '/accounts/summary')).status, 200);
    const denied = await get('viewOnly', '/accounts/export');
    assert.equal(denied.status, 403);
    assert.equal((await get('exportOnly', '/accounts/export')).status, 403);
    assert.equal((await get('exportOnly', '/accounts/summary')).status, 403);
  });

  await t.test('cartera asignada: solo las cuentas de sus clientes, en totales y archivo', async () => {
    const summary = await get('portfolio', '/accounts/summary');
    assert.deepEqual(summary.json.totals, [{ currency: 'DOP', accounts: 1, activeAccounts: 1, dormantAccounts: 0, ledgerBalance: '1500.50', heldBalance: '100.00' }]);
    const [, ...rows] = parse((await get('portfolio', '/accounts/export')).text);
    assert.deepEqual(rows.map(row => row[1]), ['Ana Reportada']);
  });

  await t.test('otra empresa no ve nada de la primera', async () => {
    const summary = await get('otherTenant', '/accounts/summary');
    assert.deepEqual(summary.json.totals, [{ currency: 'DOP', accounts: 1, activeAccounts: 1, dormantAccounts: 0, ledgerBalance: '999.99', heldBalance: '0.00' }]);
    const out = await get('otherTenant', '/accounts/export');
    assert.doesNotMatch(out.text, /Reportada|Saldado|1500\.50/);
    assert.match(out.text, /Ernesto Ajeno/);
  });

  await t.test('si la bitácora falla no hay archivo', async () => {
    const before = Number((await sql(f, `SELECT count(*) FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'`, [f.tenantId])).rows[0].count);
    const owner = new pg.Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      await owner.query(`CREATE OR REPLACE FUNCTION zz_test_fail_report() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.action = 'REPORT_EXPORTED' THEN RAISE EXCEPTION 'bitácora no disponible'; END IF; RETURN NEW; END $$`);
      await owner.query('CREATE TRIGGER zz_test_fail_report BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION zz_test_fail_report()');
      const out = await get('reporter', '/accounts/export');
      assert.equal(out.status, 500);
      assert.doesNotMatch(out.text, /Reportada/);
    } finally {
      await owner.query('DROP TRIGGER IF EXISTS zz_test_fail_report ON audit_logs');
      await owner.query('DROP FUNCTION IF EXISTS zz_test_fail_report()');
      await owner.end();
    }
    const after = Number((await sql(f, `SELECT count(*) FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'`, [f.tenantId])).rows[0].count);
    assert.equal(after, before);
  });

  await t.test('consultar el reporte no escribe en cuentas, movimientos ni retenciones', async () => {
    const snapshot = async () => (await sql(f, `SELECT
        (SELECT count(*) FROM customer_accounts WHERE tenant_id=$1)::int AS accounts,
        (SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1)::int AS movements,
        (SELECT count(*) FROM customer_account_holds WHERE tenant_id=$1)::int AS holds,
        (SELECT max(updated_at) FROM customer_accounts WHERE tenant_id=$1)::text AS updated`, [f.tenantId])).rows[0];
    const before = await snapshot();
    await get('reporter', '/accounts/summary');
    await get('reporter', '/accounts/export');
    assert.deepEqual(await snapshot(), before);
  });
});
