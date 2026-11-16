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
 * Inactividad de cuentas (2026-11-09, decisión del propietario): marcar y avisar, sin bloquear. Cuenta solo la
 * actividad del titular; los intereses, los débitos automáticos y las correcciones no reinician el plazo. Sale sola
 * con la siguiente operación del titular. Avisos al personal 30 días antes y al quedar inactiva.
 *
 * Todo lo que se prueba corre con el rol runtime real (arnés de seguridad). La historia con fechas pasadas no se puede
 * producir con los flujos reales sin esperar meses, así que el superusuario del clúster desechable
 * (`SECURITY_SWEEP_ADMIN_URL`) la escribe con `session_replication_role = replica`, como la prueba de volumen de la
 * supervisión SoD. Nunca fuera del clúster desechable; sin esa conexión la prueba se omite.
 */
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const adminUrl = process.env.SECURITY_SWEEP_ADMIN_URL;
const trustDir = mkdtempSync(join(tmpdir(), 'accounts-dormancy-trust-'));
const trustFile = join(trustDir, 'trust.json');
const signer = testSigner('regauth-accounts-dormancy');
writeFileSync(trustFile, JSON.stringify(trustFor([{ signer }])));
process.env.REGULATORY_TRUST_FILE = trustFile;
const TEST_RNC = '130862346';

test('PostgreSQL: inactividad de cuentas (marcar y avisar)', { skip: !enabled || !adminUrl }, async (t) => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const { accountsRouter } = await import('../src/modules/accounts/accounts.routes.js');
  const accounts = await import('../src/modules/accounts/accounts.service.js');
  const identity = await import('../src/modules/identity/identity.service.js');
  const worker = await import('../src/modules/notifications/notification-worker.service.js');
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

  const sql = (f: Fixture, text: string, values: unknown[] = []) =>
    withBranch(f, () => withTenant(f.tenantId, c => c.query(text, values)));
  const req = (f: Fixture, actor: string, body: unknown = {}, params: Record<string, string> = {}) =>
    fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
  const call = <T>(f: Fixture, work: () => Promise<T>) => withBranch(f, work);

  async function fixture(label: string) {
    const client = await pool.connect();
    let f: Fixture;
    try {
      f = await seedCashTenant(client, { label: `DOR ${label}` });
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
  async function customer(f: Fixture, first: string, last: string) {
    const id = randomUUID();
    await sql(f, `INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
        approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$6,$7,'8095550177',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [id, f.tenantId, f.ownerId, f.policyVersionId, f.branchId, first, last]);
    return id;
  }
  async function product(f: Fixture, code: string, dormancyDays: number | null) {
    return await call(f, () => accounts.createProduct(req(f, f.ownerId, { code, productType: 'SAVINGS_DEMAND',
      version: { name: `Ahorro ${code}`, changeReason: 'Producto de prueba', requiresIdentityDocument: false,
        ...(dormancyDays ? { dormancyDays } : {}) } }))) as { id: string };
  }
  async function open(f: Fixture, requester: string, decider: string, productId: string, clientId: string) {
    const requested = (await call(f, () => accounts.requestAccount(req(f, requester,
      { productId, clientId, idempotencyKey: randomUUID() }))) as { body: { id: string; version: number } }).body;
    const active = await call(f, () => accounts.approveAccount(req(f, decider, { version: requested.version, reason: 'Aprobada' },
      { accountId: requested.id }))) as { id: string; version: number; accountNumber: string };
    return active;
  }

  // ---- Historia con fechas pasadas: solo el superusuario del clúster desechable, sin guardas ni claves foráneas ----
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  t.after(async () => { await admin.end().catch(() => undefined); });
  async function history(work: () => Promise<void>) {
    await admin.query('BEGIN');
    await admin.query('SET LOCAL session_replication_role = replica');
    try { await work(); await admin.query('COMMIT'); } catch (error) { await admin.query('ROLLBACK'); throw error; }
  }
  const activatedDaysAgo = (f: Fixture, accountId: string, days: number) => admin.query(
    `UPDATE customer_accounts SET activated_at = now() - make_interval(days => $3) WHERE tenant_id=$1 AND id=$2`,
    [f.tenantId, accountId, days]);
  async function movement(f: Fixture, accountId: string, type: string, direction: 'CREDIT' | 'DEBIT', daysAgo: number,
    extra: { sourceType?: string; sourceId?: string; reversalOf?: string } = {}) {
    const row = await admin.query<{ id: string }>(`INSERT INTO customer_account_movements (tenant_id, account_id, sequence,
        movement_type, direction, amount, currency, operational_date, created_by, source_module, source_type, source_id,
        idempotency_key, request_fingerprint, reversal_of)
      VALUES ($1, $2, (SELECT coalesce(max(sequence), 0) + 1 FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2),
        $3, $4, 100.00, 'DOP',
        ((now() AT TIME ZONE (SELECT timezone FROM organizations WHERE id=$1))::date - $5::integer),
        $6, 'tests', $7, $8, gen_random_uuid(), repeat('a', 64), $9)
      RETURNING id`,
    [f.tenantId, accountId, type, direction, daysAgo, f.ownerId, extra.sourceType ?? 'dormancy_fixture', extra.sourceId ?? null,
      extra.reversalOf ?? null]);
    return row.rows[0]!.id;
  }
  async function loanPayment(f: Fixture, accountId: string, clientId: string, origin: 'AUTO_DEBIT' | 'MANUAL', daysAgo: number) {
    const paymentId = randomUUID();
    const movementId = await movement(f, accountId, 'LOAN_PAYMENT', 'DEBIT', daysAgo, { sourceType: 'payment', sourceId: paymentId });
    const automatic = origin === 'AUTO_DEBIT';
    await admin.query(`INSERT INTO customer_account_loan_payments (id, tenant_id, account_id, loan_id, client_id, branch_id,
        collection_branch_id, currency, amount, payment_type, authorization_method, authorization_reference, requires_approval,
        status, requested_by, payment_id, idempotency_key, request_fingerprint, origin, mandate_id, execution_id,
        executed_by, executed_at, operational_date, receipt_number, accounting_event_id, account_movement_id, voucher_number)
      VALUES (gen_random_uuid(), $1, $2, gen_random_uuid(), $3, $4, $4, 'DOP', 100.00, 'INSTALLMENT', $5, $6, false,
        'EXECUTED', $7, $8::uuid, gen_random_uuid(), repeat('b', 64), $9, $10, $11,
        $7, now(), (SELECT operational_date FROM customer_account_movements WHERE tenant_id=$1 AND id=$12),
        'REC-FIXTURE-' || left($8::text, 8), gen_random_uuid(), $12, 'MOV-FIXTURE-' || left($8::text, 8))`,
    [f.tenantId, accountId, clientId, f.branchId, automatic ? 'STANDING_MANDATE' : 'IN_PERSON_CONFIRMATION',
      `AUT-${randomUUID().slice(0, 8)}`, f.ownerId, paymentId, origin, automatic ? randomUUID() : null, automatic ? randomUUID() : null,
      movementId]);
  }

  // ===================== Datos =====================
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
  const dormancy = await product(f, 'AHO-DOR', 90);
  const plain = await product(f, 'AHO-SIN', null);
  const holders: Record<string, string> = {};
  const opened: Record<string, { id: string; version: number; accountNumber: string }> = {};
  for (const key of ['current', 'soon', 'dormant', 'untouched', 'manualLoan', 'transferIn', 'noDormancy', 'closed']) {
    holders[key] = await customer(f, 'Titular', key);
    opened[key] = await open(f, manager, approver, key === 'noDormancy' ? plain.id : dormancy.id, holders[key]!);
  }
  await call(f, () => accounts.closeAccount(req(f, manager, { version: opened.closed!.version, reason: 'Cierre a solicitud del titular' },
    { accountId: opened.closed!.id })));
  const gProduct = await product(g, 'AHO-DOR-B', 90);
  const gHolder = await customer(g, 'Ajeno', 'Inactivo');
  const gAccount = await open(g, g.ownerId, gApprover, gProduct.id, gHolder);

  await history(async () => {
    for (const key of Object.keys(opened)) await activatedDaysAgo(f, opened[key]!.id, key === 'untouched' ? 120 : 200);
    // Inactiva hace 10 días: dentro de la búsqueda hacia atrás del planificador.
    await activatedDaysAgo(g, gAccount.id, 100);
    await movement(f, opened.current!.id, 'CASH_DEPOSIT', 'CREDIT', 10);
    await movement(f, opened.soon!.id, 'CASH_WITHDRAWAL', 'DEBIT', 70);
    // Inactiva: la última operación del titular hace 150 días; después solo intereses, un débito automático y una
    // corrección, que no cuentan.
    const deposit = await movement(f, opened.dormant!.id, 'CASH_DEPOSIT', 'CREDIT', 150);
    await movement(f, opened.dormant!.id, 'INTEREST_CREDIT', 'CREDIT', 5);
    await loanPayment(f, opened.dormant!.id, holders.dormant!, 'AUTO_DEBIT', 3);
    await movement(f, opened.dormant!.id, 'CASH_DEPOSIT', 'DEBIT', 2, { reversalOf: deposit });
    await loanPayment(f, opened.manualLoan!.id, holders.manualLoan!, 'MANUAL', 5);
    await movement(f, opened.manualLoan!.id, 'CASH_DEPOSIT', 'CREDIT', 160);
    await movement(f, opened.transferIn!.id, 'TRANSFER_IN', 'CREDIT', 1);
  });

  // ===================== HTTP con el router real de Cuentas =====================
  const everywhere = { ...f.branchContext, canViewAll: true };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: unknown }> = {
    viewer: { tenantId: f.tenantId, userId: manager, permissions: ['accounts.view', 'reports.export', 'clients.view'], branchContext: everywhere },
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
    return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  const today = (await sql(f, `SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const shift = (days: number) => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  const states = async (actor = 'viewer') => {
    const list = await get(actor, '/accounts?pageSize=100');
    assert.equal(list.status, 200, list.text);
    return new Map<string, { activityState: string; lastCustomerActivityOn: string | null; dormantOn: string | null }>(
      list.json.items.map((item: { id: string }) => [item.id, item]));
  };

  await t.test('estado calculado con la actividad del titular; intereses, débitos automáticos y correcciones no cuentan', async () => {
    const byId = await states();
    const expect = (key: string, state: string, last: string | null, dormantOn: string | null) => {
      const item = byId.get(opened[key]!.id)!;
      assert.deepEqual([item.activityState, item.lastCustomerActivityOn, item.dormantOn], [state, last, dormantOn], key);
    };
    expect('current', 'ACTIVE', shift(-10), shift(80));
    expect('soon', 'APPROACHING', shift(-70), shift(20));
    expect('dormant', 'DORMANT', shift(-150), shift(-60));
    expect('untouched', 'DORMANT', shift(-120), shift(-30));
    expect('manualLoan', 'ACTIVE', shift(-5), shift(85));
    expect('transferIn', 'ACTIVE', shift(-1), shift(89));
    expect('noDormancy', 'NOT_APPLICABLE', shift(-200), null);
    expect('closed', 'NOT_APPLICABLE', shift(-200), null);
  });

  await t.test('el filtro de inactividad se aplica igual a listado, totales y archivo', async () => {
    const list = await get('viewer', '/accounts?activity=DORMANT&pageSize=100');
    assert.deepEqual(list.json.items.map((item: { id: string }) => item.id).sort(), [opened.dormant!.id, opened.untouched!.id].sort());
    const summary = await get('viewer', '/accounts/summary');
    assert.equal(summary.json.totals[0].dormantAccounts, 2);
    const dormantSummary = await get('viewer', '/accounts/summary?activity=DORMANT');
    assert.equal(dormantSummary.json.totals[0].accounts, 2);
    const csv = (await get('viewer', '/accounts/export?activity=APPROACHING')).text.replace(/^﻿/, '').split('\n');
    assert.equal(csv.length, 2);
    assert.match(csv[0]!, /"Última actividad del titular";"Inactividad"$/);
    assert.match(csv[1]!, new RegExp(`"${shift(-70)}";"Próxima a inactividad"$`));
    assert.equal((await get('viewer', '/accounts?activity=DORMIDA')).status, 400);
    // Otra empresa no ve las cuentas inactivas de esta.
    const other = await get('otherTenant', '/accounts?activity=DORMANT&pageSize=100');
    assert.deepEqual(other.json.items.map((item: { id: string }) => item.id), [gAccount.id]);
  });

  const outbox = async (fx: Fixture) => (await sql(fx, `SELECT deduplication_key AS key, status, last_error AS "lastError",
      resource_type AS "resourceType", body, metadata FROM notification_outbox
     WHERE tenant_id=$1 AND aggregate_type='customer_account_dormancy' ORDER BY deduplication_key`, [fx.tenantId])).rows;

  await t.test('el planificador avisa 30 días antes y al quedar inactiva, una sola vez', async () => {
    await worker.queueScheduledNotifications();
    await worker.queueScheduledNotifications();
    const rows = await outbox(f);
    assert.deepEqual(rows.map(row => row.key), [
      `account-dormancy-soon:${opened.soon!.id}:${shift(20)}`,
      `account-dormant:${opened.dormant!.id}:${shift(-60)}`,
      `account-dormant:${opened.untouched!.id}:${shift(-30)}`
    ].sort());
    for (const row of rows) {
      assert.equal(row.resourceType, 'customer_account');
      assert.doesNotMatch(row.body, /Titular|DOP|100\.00/);
    }
    assert.equal((await outbox(g)).length, 1);
  });

  await t.test('una operación del titular reactiva la cuenta y el aviso pendiente deja de aplicar', async () => {
    await history(async () => { await movement(f, opened.soon!.id, 'CASH_DEPOSIT', 'CREDIT', 0); });
    const byId = await states();
    assert.equal(byId.get(opened.soon!.id)!.activityState, 'ACTIVE');
    await worker.processNotificationOutbox();
    const rows = await outbox(f);
    const soon = rows.find(row => row.key.startsWith('account-dormancy-soon:'))!;
    assert.equal(soon.status, 'PROCESSED');
    assert.match(soon.lastError, /no vigente/);
    const inbox = (await sql(f, `SELECT resource_id::text AS "resourceId", title, metadata FROM notifications
       WHERE tenant_id=$1 AND recipient_user_id=$2 AND resource_type='customer_account' ORDER BY resource_id`, [f.tenantId, f.ownerId])).rows;
    assert.deepEqual(inbox.map(row => row.resourceId).sort(), [opened.dormant!.id, opened.untouched!.id].sort());
    assert.ok(inbox.every(row => row.title === 'Cuenta inactiva' && row.metadata.alertCode === 'ACCOUNT_DORMANT'));
    // El planificador no vuelve a avisar de la cuenta reactivada.
    await worker.queueScheduledNotifications();
    assert.equal((await outbox(f)).filter(row => row.key.includes(opened.soon!.id)).length, 1);
  });

  await t.test('la bandeja oculta el aviso sin permiso de Cuentas y respeta la cartera asignada al abrirlo', async () => {
    const repository = await import('../src/modules/notifications/notifications.repository.js');
    const access = { loans: true, payments: true, clients: true, organization: true, assignedOnly: false, readArchivedClients: false };
    const listed = async (accountsAccess: boolean) => (await sql(f, 'SELECT 1').then(() => withBranch(f, () => withTenant(f.tenantId,
      c => repository.listNotifications(c, f.tenantId, f.ownerId, 1, 50, false, [], { ...access, accounts: accountsAccess })))))
      .items.filter((item: { title: string; restricted: boolean; resourceType: string | null }) =>
        item.title === 'Cuenta inactiva' || item.restricted);
    const visible = await listed(true);
    assert.ok(visible.length >= 2 && visible.every((item: { restricted: boolean; resourceType: string | null }) =>
      !item.restricted && item.resourceType === 'customer_account'));
    const hidden = await listed(false);
    assert.ok(hidden.length >= 2 && hidden.every((item: { restricted: boolean; resourceType: string | null }) =>
      item.restricted && item.resourceType === null));
    // Abrir con cartera asignada: solo la cuenta de un cliente propio.
    await sql(f, `INSERT INTO business_officer_assignments (tenant_id, officer_user_id, status, reason, assigned_by)
      VALUES ($1, $2, 'ACTIVE', 'Alta de Oficial de negocios en pruebas.', $3) ON CONFLICT DO NOTHING`, [f.tenantId, f.officerId, f.ownerId]);
    await sql(f, 'UPDATE clients SET assigned_to=$3 WHERE tenant_id=$1 AND id=$2', [f.tenantId, holders.dormant, f.officerId]);
    const exists = (accountId: string) => withBranch(f, () => withTenant(f.tenantId, c => repository.resourceExistsForUser(c, {
      tenantId: f.tenantId, userId: f.officerId, resourceType: 'customer_account', resourceId: accountId, assignedOnly: true })));
    assert.equal(await exists(opened.dormant!.id), true);
    assert.equal(await exists(opened.untouched!.id), false);
    const otherTenant = await withBranch(f, () => withTenant(f.tenantId, c => repository.resourceExistsForUser(c, {
      tenantId: f.tenantId, userId: f.ownerId, resourceType: 'customer_account', resourceId: gAccount.id, assignedOnly: false })));
    assert.equal(otherTenant, false);
  });

  await t.test('marcar no bloquea: la cuenta inactiva sigue admitiendo sus operaciones y su cierre', async () => {
    // Quien gestiona la cuenta conserva todas sus acciones: la inactividad no cambia estado, restricción ni capacidades.
    const detail = await call(f, () => accounts.accountDetail(req(f, manager, {}, { accountId: opened.untouched!.id }))) as {
      activityState: string; status: string; restriction: string; capabilities: Record<string, boolean> };
    assert.deepEqual([detail.activityState, detail.status, detail.restriction], ['DORMANT', 'ACTIVE', 'NONE']);
    for (const capability of ['canDeposit', 'canWithdraw', 'canTransfer', 'canRestrict', 'canSuspend', 'canClose']) {
      assert.equal(detail.capabilities[capability], true, capability);
    }
  });
});
