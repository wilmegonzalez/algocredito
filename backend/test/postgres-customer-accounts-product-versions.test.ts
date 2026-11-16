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
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { authorizationDocument, signEnvelope, testSigner, trustFor } from './helpers/regulatory-signing.js';

/**
 * Versión nueva de un producto de cuentas (2026-11-10): publicar desde la versión vigente, rechazar una publicación
 * preparada sobre una versión ya superada y comprobar que las cuentas abiertas y las solicitudes pendientes conservan
 * la versión con la que se pidieron (saldo mínimo, disponible e inactividad). HTTP real sobre el router de Cuentas,
 * PostgreSQL desechable y, con el arnés de seguridad, el rol runtime sin BYPASSRLS. La conexión del dueño solo
 * prepara lo que el runtime no puede (tipos sintéticos de movimiento, importación regulatoria, decisión de plataforma).
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-versions-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-accounts-versions');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL: versión nueva de productos de cuentas', { skip: !enabled }, async (t) => {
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
      f = await seedCashTenant(client, { label: `VER ${label}` });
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

  // ===================== Datos: empresa A con un producto en v1 y una cuenta abierta, empresa B aparte =====================
  const f = await fixture('A');
  const g = await fixture('B');
  const approver = await member(f, 'aprobador'), manager = await member(f, 'gestor');
  for (const actor of [f.ownerId, approver, manager]) {
    await call(f, () => identity.submitDeclaration(req(f, actor, { statement: 'NO_RELEVANT_RELATIONSHIPS' })));
  }
  const today = (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const v1 = { name: 'Ahorro versionado', changeReason: 'Producto de prueba', requiresIdentityDocument: false,
    minBalance: '100.00', dualControlThreshold: '20000.00', dormancyDays: 365 };
  const created = await call(f, () => accounts.createProduct(req(f, f.ownerId, { code: 'AHO-VER', productType: 'SAVINGS_DEMAND',
    version: v1 }))) as { id: string; currentVersion: number };
  assert.equal(created.currentVersion, 1);
  const gProduct = await call(g, () => accounts.createProduct(req(g, g.ownerId, { code: 'AHO-OTRA', productType: 'SAVINGS_DEMAND',
    version: { name: 'Ahorro otra empresa', changeReason: 'Producto de prueba', requiresIdentityDocument: false } }))) as { id: string };

  async function request(clientId: string) {
    return (await call(f, () => accounts.requestAccount(req(f, manager,
      { productId: created.id, clientId, idempotencyKey: randomUUID() }))) as { body: { id: string; version: number } }).body;
  }
  async function approve(requested: { id: string; version: number }) {
    const active = await call(f, () => accounts.approveAccount(req(f, approver, { version: requested.version, reason: 'Aprobada' },
      { accountId: requested.id }))) as { id: string; status: string };
    assert.equal(active.status, 'ACTIVE');
    return active.id;
  }
  const credit = (accountId: string, amount: string) =>
    withBranch(f, () => withTenant(f.tenantId, c => ledger.postMovement(c, {
      tenantId: f.tenantId, accountId, movementType: 'TEST_CREDIT', direction: 'CREDIT', amount, currency: 'DOP',
      operationalDate: today, actorId: manager, sourceModule: 'tests', sourceType: 'version_fixture', idempotencyKey: randomUUID()
    })));
  const detail = (accountId: string) => call(f, () => accounts.accountDetail(req(f, f.ownerId, {}, { accountId }))) as Promise<{
    productVersion: number; minimumBalance: string; availableBalance: string; dormancyDays: number | null }>;
  const versionRows = async () => (await sql(f, `SELECT version, change_reason AS reason, created_by AS "createdBy"
    FROM account_product_versions WHERE tenant_id=$1 AND product_id=$2 ORDER BY version`, [f.tenantId, created.id])).rows as
    Array<{ version: number; reason: string; createdBy: string }>;
  const audits = async () => (await sql(f, `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND entity_id=$2
    AND action='ACCOUNT_PRODUCT_VERSION_PUBLISHED' ORDER BY created_at`, [f.tenantId, created.id])).rows as Array<{ metadata: any }>;

  const ana = await customer(f, 'Ana', 'Primera');
  const beto = await customer(f, 'Beto', 'Pendiente');
  const carla = await customer(f, 'Carla', 'Nueva');
  const oldAccount = await approve(await request(ana));
  const pendingRequest = await request(beto);
  await credit(oldAccount, '1000.00');

  // ===================== Servidor HTTP con el router real de Cuentas =====================
  const everywhere = { ...f.branchContext, canViewAll: true };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: unknown }> = {
    manager: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'accounts.products.manage'], branchContext: everywhere },
    viewer: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view'], branchContext: everywhere },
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
  const http = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'x-test-actor': actor, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  const publish = (actor: string, body: unknown, productId = created.id) => http(actor, 'POST', `/accounts/products/${productId}/versions`, body);
  const v2 = { ...v1, name: 'Ahorro versionado 2', minBalance: '300.00', dualControlThreshold: '5000.00', dormancyDays: 180,
    changeReason: 'Saldo mínimo mayor y plazo de inactividad más corto' };

  await t.test('sin permiso de productos, desde otra empresa o con datos inválidos no publica nada', async () => {
    assert.equal((await publish('viewer', { ...v2, expectedVersion: 1 })).status, 403);
    assert.equal((await publish('otherTenant', { ...v2, expectedVersion: 1 })).status, 404);
    for (const expectedVersion of [0, 1.5, 'uno']) {
      assert.equal((await publish('manager', { ...v2, expectedVersion })).status, 400, `expectedVersion ${String(expectedVersion)}`);
    }
    assert.equal((await publish('manager', { ...v2, expectedVersion: 1, overdraftLimit: '10.00' })).status, 400);
    assert.equal((await publish('manager', { ...v2, expectedVersion: 1, changeReason: 'x' })).status, 400);
    const noApproval = await publish('manager', { ...v2, expectedVersion: 1, requiresOpeningApproval: false });
    assert.equal(noApproval.status, 422);
    assert.equal(noApproval.json.code, 'ACCOUNT_PRODUCT_APPROVAL_REQUIRED');
    assert.deepEqual((await versionRows()).map(row => row.version), [1]);
    assert.equal((await audits()).length, 0);
  });

  await t.test('publica desde la vigente: v2 con su motivo, autor y auditoría', async () => {
    const response = await publish('manager', { ...v2, expectedVersion: 1 });
    assert.equal(response.status, 201);
    assert.equal(response.json.currentVersion, 2);
    assert.equal(response.json.minBalance, '300.00');
    assert.equal(response.json.dormancyDays, 180);
    const rows = await versionRows();
    assert.deepEqual(rows.map(row => [row.version, row.reason, row.createdBy]),
      [[1, 'Producto de prueba', f.ownerId], [2, v2.changeReason, manager]]);
    const logged = await audits();
    assert.equal(logged.length, 1);
    assert.deepEqual({ version: logged[0]!.metadata.version, previousVersion: logged[0]!.metadata.previousVersion,
      reason: logged[0]!.metadata.reason }, { version: 2, previousVersion: 1, reason: v2.changeReason });
    const history = await http('manager', 'GET', `/accounts/products/${created.id}`);
    assert.equal(history.status, 200);
    assert.deepEqual(history.json.versions.map((item: { version: number }) => item.version), [2, 1]);
    assert.match(String(history.json.versions[0].createdByName), /gestor/);
  });

  await t.test('una publicación preparada sobre una versión superada se rechaza sin escribir', async () => {
    const stale = await publish('manager', { ...v2, name: 'Pisaría la v2', expectedVersion: 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.code, 'ACCOUNT_PRODUCT_VERSION_STALE');
    assert.match(stale.json.message, /versión 2/);
    assert.deepEqual((await versionRows()).map(row => row.version), [1, 2]);
    assert.equal((await audits()).length, 1);
    // Sin expectedVersion se conserva el contrato anterior de la API (integraciones existentes).
    const legacy = await publish('manager', { ...v2, name: 'Ahorro versionado 3', changeReason: 'Publicación sin versión esperada' });
    assert.equal(legacy.status, 201);
    assert.equal(legacy.json.currentVersion, 3);
  });

  await t.test('dos personas publican a la vez desde la misma versión: solo una gana', async () => {
    const attempts = await Promise.all(['A', 'B'].map(label =>
      publish('manager', { ...v2, name: `Ahorro concurrente ${label}`, changeReason: `Cambio concurrente ${label}`, expectedVersion: 3 })));
    assert.deepEqual(attempts.map(item => item.status).sort(), [201, 409]);
    const rows = await versionRows();
    assert.deepEqual(rows.map(row => row.version), [1, 2, 3, 4]);
    const product = (await sql(f, 'SELECT current_version FROM account_products WHERE id=$1', [created.id])).rows[0];
    assert.equal(product.current_version, 4);
    assert.equal((await audits()).length, 3);
  });

  await t.test('las cuentas abiertas y las solicitudes pendientes conservan su versión; las nuevas usan la vigente', async () => {
    const old = await detail(oldAccount);
    assert.equal(old.productVersion, 1);
    assert.equal(old.minimumBalance, '100.00');
    assert.equal(old.availableBalance, '900.00');
    assert.equal(old.dormancyDays, 365);
    const lateApproved = await approve(pendingRequest);
    const pending = await detail(lateApproved);
    assert.equal(pending.productVersion, 1, 'la solicitud se aprobó después de publicar y conserva la versión pedida');
    assert.equal(pending.dormancyDays, 365);
    const fresh = await approve(await request(carla));
    await credit(fresh, '1000.00');
    const current = await detail(fresh);
    assert.equal(current.productVersion, 4);
    assert.equal(current.minimumBalance, '300.00');
    assert.equal(current.availableBalance, '700.00');
    assert.equal(current.dormancyDays, 180);
    // La guarda canónica de 162 aplica el saldo mínimo de cada versión.
    const canonical = (await sql(f, `SELECT customer_account_minimum_balance_162($1,$2)::text AS old,
      customer_account_minimum_balance_162($1,$3)::text AS fresh`, [f.tenantId, oldAccount, fresh])).rows[0];
    assert.deepEqual(canonical, { old: '100.00', fresh: '300.00' });
  });

  await t.test('la otra empresa no ve ni versiona el producto ajeno; el suyo sigue en v1', async () => {
    assert.equal((await http('otherTenant', 'GET', `/accounts/products/${created.id}`)).status, 404);
    const own = await call(g, () => accounts.productDetail(req(g, g.ownerId, {}, { productId: gProduct.id }))) as { currentVersion: number };
    assert.equal(own.currentVersion, 1);
  });
});
