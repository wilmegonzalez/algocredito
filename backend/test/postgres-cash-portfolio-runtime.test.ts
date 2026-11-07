import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type Request, type Response } from 'express';
import pg from 'pg';
import { fakeRequest, note, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';

/*
 * Cobros por rol con el rol de ejecución real: no propietario, sin BYPASSRLS, FORCE RLS.
 * Los permisos son los de los roles del sistema, no una lista hecha para la prueba.
 * La matriz completa con Cuentas está en postgres-customer-accounts-integration.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
process.env.DEV_SUBSCRIPTION_SIMULATOR ??= 'true';

test('PostgreSQL: cajeros, cobradores y gestores cobran según su alcance con el rol de ejecución', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { paymentsRouter } = await import('../src/modules/payments/payments.routes.js');
  const { loansRouter } = await import('../src/modules/loans/loans.routes.js');
  const { customersRouter } = await import('../src/modules/customers/customers.routes.js');
  const { DEFAULT_TENANT_ROLES } = await import('../src/core/security/permissions.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const system = (code: string) => [...DEFAULT_TENANT_ROLES.find((role) => role.code === code)!.permissions] as string[];
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL ? new pg.Pool({ connectionString: process.env.SECURITY_SWEEP_ADMIN_URL }) : pool;

  const whoami = (await pool.query(`SELECT current_user AS name, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`)).rows[0];
  assert.equal(whoami.rolsuper, false); assert.equal(whoami.rolbypassrls, false);

  let f!: CashFixture; let g!: CashFixture; let north!: string;
  const loans: Record<string, { loanId: string; clientId: string }> = {};
  const setup = await admin.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Caja runtime' });
    g = await seedCashTenant(setup, { label: 'Otra caja runtime' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(`INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
      SELECT tenant_id, 'NORTERT', 'Norte runtime', currency, timezone, false, 'ACTIVE' FROM branches WHERE id=$1 RETURNING id`, [f.branchId])).rows[0].id;
    await setup.query(`UPDATE organizations SET require_identity_document_for_disbursement=false, require_signed_contract_for_disbursement=false,
      require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [f.tenantId]);
    await setup.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
    for (const officerUserId of [f.officerId, f.cashierId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture', effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    await setup.query(`SELECT set_config('app.tenant_id', '', false)`);
  } finally { setup.release(); }

  const owner = (branchId: string, loanId: string, key: string) => {
    const value = fakeRequest(f, f.ownerId, { role: 'OWNER', permissions: ['*'], body: { expectedLoanId: loanId, reason: 'Desembolso de la matriz', method: 'TRANSFER' }, params: { id: loanId } }) as any;
    value.query = {}; value.headers = {}; value.get = (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined;
    value.branchContext = { ...f.branchContext, mode: 'BRANCH', branchId, canViewAll: true, allowedBranchIds: [f.branchId, north] };
    return value as Request;
  };
  const seed = async (key: string, branchId: string, assignedTo: string | null) => {
    const clientId = randomUUID(); const loanId = randomUUID();
    const client = await admin.connect();
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
      await client.query(`INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
        VALUES ($1,$2,$3,'Caja','8095550100',$4,$4,now(),'APPROVED','ACTIVE',$5,'{}',$6,$6,$7)`, [clientId, f.tenantId, `CLI${key}`, f.ownerId, f.policyVersionId, branchId, assignedTo]);
      await client.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,assigned_to,approved_at,approved_by,charges,policy_version_id,policy_snapshot,product_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,$4,'DOP',1000,24,4,'MONTHLY',((now() AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,0,1000,'READY_FOR_DISBURSEMENT',$5,$6,now(),$5,'[]'::jsonb,$7,'{}','{}',$8,$8)`,
      [loanId, f.tenantId, clientId, `RT-${key}-${loanId.slice(0, 6)}`, f.ownerId, assignedTo, f.policyVersionId, branchId]);
      await client.query(`SELECT set_config('app.tenant_id', '', false)`);
    } finally { client.release(); }
    const context = { mode: 'BRANCH', branchId, canViewAll: true, allowedBranchIds: [f.branchId, north], branches: [] };
    let status = 200; let error: unknown;
    await runWithBranchContext(context as never, () => postLoanDisbursement(owner(branchId, loanId, randomUUID()),
      { status(value: number) { status = value; return this; }, json() { return this; } } as unknown as Response, (value) => { error = value; }));
    assert.equal(error, undefined); assert.ok([200, 201].includes(status));
    loans[key] = { loanId, clientId };
  };
  await seed('Gestor', f.branchId, f.officerId);
  await seed('Cobrador', f.branchId, f.cashierId);
  await seed('SinGestor', f.branchId, null);
  await seed('Norte', north, null);

  const inMain = { mode: 'BRANCH', branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId], branches: [] };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; role: string; roleCode: string; context: any }> = {
    CASHIER: { tenantId: f.tenantId, userId: f.ownerId, permissions: system('CASHIER'), role: 'CUSTOM', roleCode: 'CASHIER', context: inMain },
    COLLECTOR: { tenantId: f.tenantId, userId: f.cashierId, permissions: system('COLLECTOR'), role: 'COLLECTOR', roleCode: 'COLLECTOR', context: inMain },
    GESTOR: { tenantId: f.tenantId, userId: f.officerId, permissions: [...system('COLLECTOR'), 'portfolio.assigned'], role: 'CUSTOM', roleCode: 'GESTOR', context: inMain },
    VIEWER: { tenantId: f.tenantId, userId: f.ownerId, permissions: system('VIEWER'), role: 'CUSTOM', roleCode: 'VIEWER', context: inMain },
    OWNER: { tenantId: f.tenantId, userId: f.ownerId, permissions: ['*'], role: 'OWNER', roleCode: 'OWNER', context: inMain },
    REVISOR: { tenantId: f.tenantId, userId: f.officerId, permissions: [...system('CASHIER'), 'cash.sessions.review'], role: 'CUSTOM', roleCode: 'REVISOR', context: inMain },
    OTRA_EMPRESA: { tenantId: g.tenantId, userId: g.ownerId, permissions: ['*'], role: 'OWNER', roleCode: 'OWNER', context: g.branchContext }
  };
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    const actor = actors[String(request.headers['x-actor'])]!;
    Object.assign(request, { auth: { ...actor, authVersion: 1 }, branchContext: actor.context });
    runWithBranchContext(actor.context, next);
  });
  app.use(paymentsRouter, loansRouter, customersRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const http = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { 'x-actor': actor, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const raw = await response.text();
    return { status: response.status, raw };
  };
  const pay = (loanId: string) => ({ loanId, amount: 25, method: 'TRANSFER', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: `TRX-${randomUUID().slice(0, 8)}` });
  t.after(async () => {
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    // Con el rol de ejecución la base es desechable: la limpieza solo aplica en el arnés completo.
    if (admin === pool) {
      const cleanup = await admin.connect();
      try { for (const fixture of [f, g]) await purgeTenant(cleanup, fixture.tenantId); } finally { cleanup.release(); }
    } else await admin.end();
    await pool.end();
  });

  await t.test('cobrar: el cajero atiende cualquier cartera; cobrador y gestor, solo la suya', async () => {
    const expected: Array<[string, string, number]> = [
      ['CASHIER', 'Gestor', 201], ['CASHIER', 'Cobrador', 201], ['CASHIER', 'SinGestor', 201], ['CASHIER', 'Norte', 404],
      ['COLLECTOR', 'Cobrador', 201], ['COLLECTOR', 'Gestor', 404], ['COLLECTOR', 'SinGestor', 404], ['COLLECTOR', 'Norte', 404],
      ['GESTOR', 'Gestor', 201], ['GESTOR', 'Cobrador', 404], ['VIEWER', 'Gestor', 403], ['OTRA_EMPRESA', 'Gestor', 404]
    ];
    const problems: string[] = [];
    for (const [actor, key, status] of expected) {
      const out = await http(actor, 'POST', '/payments', pay(loans[key]!.loanId));
      if (out.status !== status) problems.push(`${actor} ${key}: ${out.status} esperado ${status} ${out.raw.slice(0, 140)}`);
    }
    assert.deepEqual(problems, []);
  });

  await t.test('consultar: la cartera limita la ficha y el listado igual que el cobro', async () => {
    const problems: string[] = [];
    for (const [actor, key, status] of [['CASHIER', 'Gestor', 200], ['CASHIER', 'SinGestor', 200], ['CASHIER', 'Norte', 404], ['COLLECTOR', 'Cobrador', 200], ['COLLECTOR', 'Gestor', 404], ['GESTOR', 'Cobrador', 404]] as const) {
      const out = await http(actor, 'GET', `/loans/${loans[key]!.loanId}`);
      if (out.status !== status) problems.push(`${actor} ${key}: ${out.status} esperado ${status}`);
    }
    const listed = await http('COLLECTOR', 'GET', '/loans?limit=100');
    if (listed.raw.includes(loans.Gestor!.loanId)) problems.push('el cobrador lista préstamos ajenos');
    if (!listed.raw.includes(loans.Cobrador!.loanId)) problems.push('el cobrador no lista los suyos');
    const all = await http('CASHIER', 'GET', '/loans?limit=100');
    if (!all.raw.includes(loans.Gestor!.loanId) || !all.raw.includes(loans.Cobrador!.loanId)) problems.push('el cajero no lista todas las carteras');
    if (all.raw.includes(loans.Norte!.loanId)) problems.push('el cajero lista otra sucursal');
    assert.deepEqual(problems, []);
  });

  await t.test('efectivo: entra por la caja de quien responde por ella, sin excepción para OWNER ni revisores', async () => {
    const cashRepository = await import('../src/modules/cash/cash.repository.js');
    const denominations = await import('../src/modules/cash/cash-denomination.repository.js');
    const client = await admin.connect();
    let drawer: string;
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false), set_config('app.branch_scope_enabled', 'true', false),
        set_config('app.branch_all', 'true', false), set_config('app.branch_ids', '', false)`, [f.tenantId]);
      const date = (await client.query(`SELECT (now() AT TIME ZONE 'America/Santo_Domingo')::date::text AS d`)).rows[0].d;
      const session = await cashRepository.openSession(client, { tenantId: f.tenantId, branchId: f.branchId, registerId: f.registerId, actorId: f.ownerId, responsibleUserId: f.cashierId,
        currency: f.currency, operationalDate: date, openingAmount: 20000, idempotencyKey: randomUUID(), sessionCode: `CAJ-${randomUUID().slice(0, 8).toUpperCase()}` });
      drawer = session.id;
      await denominations.recordDenominationMovements(client, { tenantId: f.tenantId, branchId: f.branchId, cashRegisterId: f.registerId, cashSessionId: drawer, cashierUserId: f.cashierId, currency: f.currency,
        direction: 'IN', sourceType: 'FUND_DELIVERY', sourceId: randomUUID(), operationalDate: date, actorId: f.ownerId, lines: [note(f, '2000.00', 10)] });
      await client.query(`SELECT set_config('app.tenant_id', '', false), set_config('app.branch_scope_enabled', '', false), set_config('app.branch_all', '', false), set_config('app.branch_ids', '', false)`);
    } finally { client.release(); }
    const cash = () => ({ loanId: loans.Cobrador!.loanId, amount: 50, method: 'CASH', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: randomUUID(),
      cashSessionId: drawer, receivedDenominationLines: [note(f, '50.00', 1)] });
    for (const [actor, status] of [['OWNER', 403], ['REVISOR', 403], ['COLLECTOR', 201]] as const) {
      const out = await http(actor, 'POST', '/payments', cash());
      assert.equal(out.status, status, `${actor}: ${out.raw.slice(0, 160)}`);
      if (status === 403) assert.equal(JSON.parse(out.raw).code, 'CASH_SESSION_RESPONSIBLE_MISMATCH');
    }
  });

  await t.test('cobros simultáneos con la misma clave: un solo efecto; un traslado de cartera no deja cobrar al anterior', async () => {
    const body = pay(loans.Cobrador!.loanId);
    const both = await Promise.all([http('COLLECTOR', 'POST', '/payments', body), http('COLLECTOR', 'POST', '/payments', body)]);
    assert.ok(both.every((out) => [200, 201].includes(out.status)), both.map((out) => `${out.status} ${out.raw.slice(0, 80)}`).join(' | '));
    const ids = both.map((out) => JSON.parse(out.raw).id);
    assert.equal(ids[0], ids[1], 'la misma operación');
    const client = await admin.connect();
    try {
      await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
      await client.query('UPDATE loans SET assigned_to=$3 WHERE tenant_id=$1 AND id=$2', [f.tenantId, loans.Cobrador!.loanId, f.officerId]);
      await client.query(`SELECT set_config('app.tenant_id', '', false)`);
    } finally { client.release(); }
    assert.equal((await http('COLLECTOR', 'POST', '/payments', pay(loans.Cobrador!.loanId))).status, 404, 'el cobrador anterior ya no cobra');
    assert.equal((await http('GESTOR', 'POST', '/payments', pay(loans.Cobrador!.loanId))).status, 201, 'el nuevo responsable sí');
    assert.equal((await http('CASHIER', 'POST', '/payments', pay(loans.Cobrador!.loanId))).status, 201, 'el cajero sigue atendiendo');
  });
});
