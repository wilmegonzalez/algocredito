import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type Request, type Response, type Router } from 'express';
import { fakeRequest, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * R-02: autorización de Contabilidad por HTTP real, con PostgreSQL desechable y
 * un rol sin BYPASSRLS. Contabilidad es institucional: la cartera comercial no
 * la limita. Sí la limitan los permisos, la sucursal y la empresa.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const CLIENT_NAME = 'ZZMARCA';
const CLIENT_PHONE = '8095559876';
const LATITUDE = '18.4861';
const LIMITED_READS = ['accounting.view', 'accounting.export', 'fiscal.view', 'fiscal.reports.export', 'payroll.view', 'clients.view', 'audit.view'];

const firstDifference = (a: string, b: string) => {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return `«${a.slice(Math.max(0, at - 60), at + 60)}» -> «${b.slice(Math.max(0, at - 60), at + 60)}»`;
};
type Route = { method: string; path: string };
const routesOf = (router: Router): Route[] => (router as unknown as {
  stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>
}).stack.filter((layer) => layer.route).flatMap((layer) => Object.keys(layer.route!.methods)
  .filter((method) => layer.route!.methods[method])
  .map((method) => ({ method: method.toUpperCase(), path: layer.route!.path })));

test('PostgreSQL: R-02 autorización contable', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { accountingRouter } = await import('../src/modules/accounting/accounting.routes.js');
  const { accountingCloseRouter } = await import('../src/modules/accounting-close/accounting-close.routes.js');
  const { financialReportingRouter } = await import('../src/modules/financial-reporting/financial-reporting.routes.js');
  const { fiscalRouter } = await import('../src/modules/fiscal/fiscal.routes.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');

  let f: CashFixture;
  let g: CashFixture;
  let north: string;
  let south: string;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 186);
    f = await seedCashTenant(setup, { label: 'R-02 A' });
    g = await seedCashTenant(setup, { label: 'R-02 B' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'SucursalNorteR02', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    south = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'SUR', 'SucursalSurC11', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    await setup.query(`UPDATE organizations SET cash_module_enabled = false,
        require_identity_document_for_disbursement = false,
        require_signed_contract_for_disbursement = false,
        require_signed_contract_copy_for_disbursement = false
      WHERE id = ANY($1::uuid[])`, [[f.tenantId, g.tenantId]]);
    for (const fixture of [f, g]) {
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenantId]);
      await setup.query(`INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
        SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'`, [fixture.tenantId]);
    }
  } finally { setup.release(); }

  const q = (fixture: CashFixture, sql: string, values: unknown[] = []) =>
    withTenant(fixture.tenantId, (client) => client.query(sql, values));
  const invoke = async (handler: any, req: Request) => {
    let status = 200; let body: any; let failure: unknown;
    const res = { status(value: number) { status = value; return this; },
      json(value: unknown) { body = value; return this; } } as unknown as Response;
    await handler(req, res, (error?: unknown) => { failure = error; });
    if (failure) throw failure;
    return { status, body };
  };
  const ownerRequest = (branchId: string, body: Record<string, unknown>, params: Record<string, string> = {}, key?: string) => ({
    query: {}, params, body, headers: {},
    get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
    auth: { userId: f.ownerId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: 'OWNER',
      roleId: randomUUID(), roleCode: 'OWNER', roleName: 'Propietario', permissions: ['*'], authVersion: 1,
      requiresPasswordChange: false, email: 'owner@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'test' } },
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId, canViewAll: true, allowedBranchIds: [f.branchId, north, south] }
  }) as unknown as Request;

  async function seedLoan(branchId: string, marker: string, assignedTo: string | null) {
    const clientId = randomUUID();
    const loanId = randomUUID();
    await q(f, `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
        approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,$3,'Prueba',$4,$5,$5,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$6,'{}'::jsonb,$7,$7)`,
    [clientId, f.tenantId, CLIENT_NAME, CLIENT_PHONE, f.ownerId, f.policyVersionId, branchId]);
    await q(f, `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
        installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
        assigned_to, approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot,
        origin_branch_id, servicing_branch_id)
      VALUES ($1,$2,$3,$4,'DOP',1000,24,4,'MONTHLY',
        ((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
        0,1000,'READY_FOR_DISBURSEMENT',$5,$6,CURRENT_TIMESTAMP,$5,'[]'::jsonb,$7,'{}'::jsonb,'{}'::jsonb,$8,$8)`,
    [loanId, f.tenantId, clientId, marker, f.ownerId, assignedTo, f.policyVersionId, branchId]);
    const out = await invoke(postLoanDisbursement, ownerRequest(branchId,
      { expectedLoanId: loanId, reason: 'Desembolso R-02', method: 'TRANSFER' }, { id: loanId }, randomUUID()));
    assert.equal(out.status, 201, JSON.stringify(out.body));
    await q(f, `UPDATE loans SET total_payable = c.total, total_interest = c.interest
      FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments
        WHERE tenant_id=$1 AND loan_id=$2 AND is_active) c WHERE tenant_id=$1 AND id=$2`, [f.tenantId, loanId]);
    return { loanId, clientId };
  }

  const mainNumber = `R02-MAIN-${randomUUID().slice(0, 6)}`;
  const northNumber = `R02-NORTH-${randomUUID().slice(0, 6)}`;
  const main = await seedLoan(f.branchId, mainNumber, null);
  const northLoan = await seedLoan(north, northNumber, null);
  const paymentKey = randomUUID();
  const paid = await invoke(postPayments, ownerRequest(f.branchId, {
    loanId: main.loanId, amount: 100, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
    collectorIsRecorder: true, idempotencyKey: paymentKey, reference: `TRX-${randomUUID().slice(0, 8)}`,
    latitude: Number(LATITUDE), longitude: -69.9312
  }));
  assert.ok([200, 201].includes(paid.status), JSON.stringify(paid.body));

  const accountId = async (fixture: CashFixture, code: string) => (await q(fixture,
    'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [fixture.tenantId, code])).rows[0].id as string;
  const date = (await q(f, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const expense = await accountId(f, '5300');
  const cash = await accountId(f, '1101');
  const service = (body: unknown, params: Record<string, string> = {}, actor = f.ownerId) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    value.query = {}; value.get = (name: string) => name.toLowerCase() === 'idempotency-key' ? randomUUID() : undefined;
    return value as Request;
  };
  const manual = async (branchId: string, description: string) => {
    const draft = await runWithBranchContext(f.branchContext, () => journal.createManualEntry(service({
      branchId, accountingDate: date, description,
      lines: [{ accountId: expense, debit: '10.00', clientId: main.clientId }, { accountId: cash, credit: '10.00' }]
    })));
    return { draft, posted: await runWithBranchContext(f.branchContext, () => journal.postManualEntry(service({}, { manualEntryId: draft.id }, f.officerId))) };
  };
  const mainEntry = await manual(f.branchId, 'Asiento principal R-02');
  const northEntry = await manual(north, 'AsientoNorteR02');
  const batch = await runWithBranchContext(f.branchContext, () => accounting.createExport(service({
    branchId: north, from: date, to: date, currency: 'DOP' }))) as { id: string };

  // --- Servidor con la identidad de cada prueba, sin sesión ni DPoP. ---------
  const context = (allowed: string[] | 'ALL', branchId: string | null = null) => allowed === 'ALL'
    ? { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [f.branchId, north, south], branches: [] }
    : { mode: 'BRANCH', branchId: branchId ?? allowed[0], canViewAll: false, allowedBranchIds: allowed, branches: [] };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: any }> = {
    none: { tenantId: f.tenantId, userId: randomUUID(), permissions: [], branchContext: context('ALL') },
    commercial: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['clients.view', 'loans.view', 'reports.view', 'payments.view', 'portfolio.assigned'], branchContext: context('ALL') },
    viewer: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['accounting.view', 'fiscal.view', 'payroll.view'], branchContext: context('ALL') },
    accountant: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view'], branchContext: context('ALL') },
    withClients: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'clients.view'], branchContext: context('ALL') },
    auditor: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'audit.view'], branchContext: context('ALL') },
    auditorPortfolio: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['accounting.view', 'audit.view', 'portfolio.assigned'], branchContext: context('ALL') },
    portfolio: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['accounting.view', 'portfolio.assigned'], branchContext: context('ALL') },
    branch: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.export', 'accounting.journal.create'], branchContext: context([f.branchId]) },
    exporter: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.export', 'fiscal.view', 'fiscal.reports.export'], branchContext: context('ALL') },
    closer: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.period.manage'], branchContext: context('ALL') },
    periodBranch: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.period.manage', 'accounting.period.reopen'], branchContext: context([f.branchId]) },
    periodSelected: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.period.manage', 'accounting.period.reopen'], branchContext: { ...context('ALL'), mode: 'BRANCH', branchId: f.branchId } },
    limitedOne: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: context([f.branchId]) },
    // Sin acceso a todas el sistema nunca da mode ALL: BRANCH_ALL_FORBIDDEN. Siempre hay una sucursal seleccionada.
    limitedTwo: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: { mode: 'BRANCH', branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId, north], branches: [] } },
    limitedTwoNorth: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: { mode: 'BRANCH', branchId: north, canViewAll: false, allowedBranchIds: [f.branchId, north], branches: [] } },
    limitedManager: { tenantId: f.tenantId, userId: f.officerId, permissions: [...LIMITED_READS, 'accounting.period.manage', 'accounting.period.reopen'], branchContext: context([f.branchId]) },
    institutional: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view'], branchContext: context('ALL') },
    otherTenant: { tenantId: g.tenantId, userId: g.ownerId, permissions: ['*'], branchContext: { ...g.branchContext } }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const actor = actors[String(req.get('x-test-actor'))];
    Object.assign(req, { auth: { ...actor, membershipId: randomUUID(), role: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM',
      roleCode: actor.permissions.includes('*') ? 'OWNER' : 'CUSTOM' }, branchContext: actor.branchContext });
    runWithBranchContext(actor.branchContext, next);
  });
  app.use('/api', accountingRouter, accountingCloseRouter, financialReportingRouter, fiscalRouter);
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const call = async (actor: string, method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-test-actor': actor, 'Idempotency-Key': randomUUID() },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }) });
    const text = await response.text();
    return { status: response.status, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  t.after(async () => {
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
    try {
      await purgeAsOwner(pool, [f.tenantId, g.tenantId],
        [f, g].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId]));
    } finally { await pool.end(); }
  });

  const allRoutes = [accountingRouter, accountingCloseRouter, financialReportingRouter, fiscalRouter].flatMap(routesOf);
  const concrete = (path: string) => path.replace(':statement', 'balance-sheet').replace(':report', '606').replace(/:[A-Za-z]+/g, randomUUID());

  await t.test('sin permisos contables, ninguna ruta responde: tampoco con permisos comerciales', async () => {
    assert.ok(allRoutes.length > 120, `solo ${allRoutes.length} rutas`);
    for (const actor of ['none', 'commercial']) {
      for (const route of allRoutes) {
        if (route.path === '/accounting/payroll-payables') continue; // Es de nómina: exige payroll.view.
        const out = await call(actor, route.method, concrete(route.path));
        assert.equal(out.status, 403, `${actor} ${route.method} ${route.path}`);
      }
    }
    assert.equal((await call('none', 'GET', '/accounting/payroll-payables')).status, 403);
  });

  await t.test('consultar no autoriza ninguna escritura ni la descarga de archivos', async () => {
    const denied: string[] = [];
    for (const route of allRoutes) {
      const isFile = /\/export$|\/exports(\/:[a-zA-Z]+\/(download|content))?$/.test(route.path)
        && route.path !== '/accounting/fiscal/exports';
      if (route.method === 'GET' && !isFile) continue;
      const out = await call('viewer', route.method, concrete(route.path));
      if (out.status !== 403) denied.push(`${route.method} ${route.path} -> ${out.status}`);
    }
    assert.deepEqual(denied, []);
  });

  await t.test('consulta contable sin permiso de clientes no entrega nombres, teléfonos ni ubicación', async () => {
    const entry = mainEntry.posted.journalEntryId as string;
    const paymentEntry = (await q(f, `SELECT id FROM accounting_journal_entries WHERE tenant_id=$1 AND source_id=$2 LIMIT 1`,
      [f.tenantId, paid.body.id ?? paid.body.payment?.id])).rows[0]?.id as string;
    assert.ok(paymentEntry, 'el cobro debe tener asiento');
    const paths = [
      '/accounting/entries', `/accounting/entries/${entry}`, `/accounting/entries/${paymentEntry}`,
      `/accounting/entries/${entry}/audit`, `/accounting/entries/${paymentEntry}/audit`,
      '/accounting/events', '/accounting/unmapped', `/accounting/reports/unaccounted?from=${date}&to=${date}`,
      `/accounting/journal?from=${date}&to=${date}`, `/accounting/ledger?accountId=${expense}&from=${date}&to=${date}`,
      '/accounting/charge-offs', '/accounting/reports/portfolio-reconciliation/loans',
      `/accounting/reports/portfolio-reconciliation/loans/${main.loanId}`, '/accounting/operational-expenses',
      `/accounting/financial-statements/accounts/${expense}/lines?to=${date}`
    ];
    const problems: string[] = [];
    for (const path of paths) {
      const out = await call('accountant', 'GET', path);
      if (out.status !== 200) problems.push(`${path}: ${out.status} ${out.text.slice(0, 160)}`);
      for (const secret of [CLIENT_NAME, CLIENT_PHONE, LATITUDE]) {
        if (out.text.includes(secret)) problems.push(`${path} expone ${secret}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  await t.test('con el permiso correspondiente, el nombre y el rastro completo siguen disponibles', async () => {
    const entry = mainEntry.posted.journalEntryId as string;
    const named = await call('withClients', 'GET', `/accounting/entries/${entry}`);
    assert.ok(named.text.includes(CLIENT_NAME));
    const audit = await call('auditor', 'GET', `/accounting/entries/${entry}/audit`);
    assert.equal(audit.status, 200);
    assert.ok(audit.json.trail.some((item: { metadata?: unknown }) => item.metadata));
    const noScope = await call('auditorPortfolio', 'GET', `/accounting/entries/${entry}/audit`);
    assert.ok(noScope.json.trail.every((item: { metadata?: unknown }) => item.metadata === undefined), 'cartera asignada: sin metadata');
    const file = await call('exporter', 'GET', `/accounting/exports/${batch.id}/download`);
    assert.equal(file.status, 200);
    assert.ok(!file.text.includes(CLIENT_NAME), 'el archivo contable no lleva nombres de clientes');
    const plain = await call('accountant', 'GET', `/accounting/entries/${entry}/audit`);
    assert.ok(plain.json.trail.length > 0, 'el rastro básico sigue visible');
    assert.ok(plain.json.trail.every((item: { metadata?: unknown; action?: string }) => item.action && item.metadata === undefined));
  });

  await t.test('la cartera comercial no limita Contabilidad', async () => {
    const entries = await call('portfolio', 'GET', '/accounting/entries');
    assert.equal(entries.status, 200);
    const ids = entries.json.map((row: { id: string }) => row.id);
    assert.ok(ids.includes(northEntry.posted.journalEntryId), 've el asiento de otra cartera y sucursal');
    const loan = await call('portfolio', 'GET', `/accounting/reports/portfolio-reconciliation/loans/${northLoan.loanId}`);
    assert.equal(loan.status, 200, loan.text.slice(0, 200));
  });

  await t.test('un usuario limitado a una sucursal no lee ni descarga lo de otra', async () => {
    const northId = northEntry.posted.journalEntryId as string;
    const reads = ['/accounting/entries', '/accounting/events', '/accounting/manual-reversal-requests',
      `/accounting/journal?from=${date}&to=${date}`, `/accounting/ledger?accountId=${expense}&from=${date}&to=${date}`,
      `/accounting/reports/trial-balance?from=${date}&to=${date}`, '/accounting/unmapped', '/accounting/charge-offs',
      '/accounting/journal-entries', `/accounting/reports/unaccounted?from=${date}&to=${date}`, '/accounting/exports',
      `/accounting/financial-statements/accounts/${expense}/lines?to=${date}`, `/accounting/financial-statements/BALANCE_SHEET?to=${date}`];
    const problems: string[] = [];
    for (const path of reads) {
      const out = await call('branch', 'GET', path);
      if (out.status !== 200 && out.status !== 403) problems.push(`${path}: ${out.status} ${out.text.slice(0, 160)}`);
      for (const secret of [northId, northNumber, 'AsientoNorteR02', 'SucursalNorteR02']) {
        if (out.text.includes(secret)) problems.push(`${path} expone ${secret}`);
      }
    }
    const balance = await call('branch', 'GET', `/accounting/reports/trial-balance?from=${date}&to=${date}`);
    const scoped = (await call('accountant', 'GET', `/accounting/reports/trial-balance?from=${date}&to=${date}&branchId=${f.branchId}`)).json;
    if (JSON.stringify(balance.json?.totals) !== JSON.stringify(scoped?.totals)) problems.push(`balanza ${JSON.stringify(balance.json?.totals)} != ${JSON.stringify(scoped?.totals)}`);
    for (const path of [`/accounting/entries/${northId}`, `/accounting/entries/${northId}/audit`,
      `/accounting/exports/${batch.id}/download`, `/accounting/reports/portfolio-reconciliation/loans/${northLoan.loanId}`,
      `/accounting/entries?branchId=${north}`, `/accounting/journal?from=${date}&to=${date}&branchId=${north}`]) {
      const out = await call('branch', 'GET', path);
      if (![403, 404].includes(out.status)) problems.push(`${path}: ${out.status} ${out.text.slice(0, 160)}`);
    }
    const list = await call('branch', 'GET', '/accounting/reports/portfolio-reconciliation/loans');
    if (list.text.includes(northNumber)) problems.push('el listado por préstamo expone otra sucursal');
    const summary = await call('branch', 'GET', '/accounting/reports/portfolio-reconciliation');
    if (summary.status !== 403) problems.push(`resumen de cartera: ${summary.status}`);
    assert.deepEqual(problems, []);
    const draft = await call('branch', 'POST', '/accounting/journal-entries', {
      branchId: north, accountingDate: date, description: 'Intento', lines: [{ accountId: expense, debit: '1.00' }, { accountId: cash, credit: '1.00' }] });
    assert.equal(draft.status, 403, draft.text.slice(0, 160));
  });

  await t.test('otra empresa no alcanza nada por identificador, filtro ni exportación', async () => {
    const entry = mainEntry.posted.journalEntryId as string;
    for (const path of [`/accounting/entries/${entry}`, `/accounting/entries/${entry}/audit`,
      `/accounting/journal-entries/${mainEntry.draft.id}`, `/accounting/exports/${batch.id}/download`,
      `/accounting/reports/portfolio-reconciliation/loans/${main.loanId}`]) {
      assert.equal((await call('otherTenant', 'GET', path)).status, 404, path);
    }
    for (const path of ['/accounting/entries', `/accounting/entries?branchId=${f.branchId}`, '/accounting/exports']) {
      const out = await call('otherTenant', 'GET', path);
      assert.ok(!out.text.includes(entry) && !out.text.includes(batch.id), path);
    }
    const foreign = await call('otherTenant', 'POST', '/accounting/journal-entries', {
      branchId: g.branchId, accountingDate: date, description: 'Cuentas ajenas',
      lines: [{ accountId: expense, debit: '1.00' }, { accountId: cash, credit: '1.00' }] });
    assert.ok(foreign.status >= 400 && foreign.status < 500 && foreign.json?.code !== 'VALIDATION_ERROR', `${foreign.status} ${foreign.text.slice(0, 160)}`);
    assert.ok([400, 404, 409, 422].includes((await call('otherTenant', 'POST', `/accounting/loans/${main.loanId}/accounting-sync`)).status));
  });

  await t.test('la conciliación la registra quien gestiona períodos; consultar no la crea', async () => {
    const before = (await q(f, 'SELECT count(*)::int AS n FROM accounting_reconciliation_runs WHERE tenant_id=$1', [f.tenantId])).rows[0].n;
    assert.equal((await call('viewer', 'POST', '/accounting/reconciliation-dashboard/runs')).status, 403);
    assert.equal((await q(f, 'SELECT count(*)::int AS n FROM accounting_reconciliation_runs WHERE tenant_id=$1', [f.tenantId])).rows[0].n, before);
    assert.equal((await call('closer', 'POST', '/accounting/reconciliation-dashboard/runs')).status, 201);
    assert.equal((await call('viewer', 'GET', '/accounting/reconciliation-dashboard/latest')).status, 200);
  });

  await t.test('segregación: nadie decide lo suyo por la API', async () => {
    const draft = await runWithBranchContext(f.branchContext, () => journal.createManualEntry(service({
      branchId: f.branchId, accountingDate: date, description: 'Autoasiento',
      lines: [{ accountId: expense, debit: '1.00' }, { accountId: cash, credit: '1.00' }] }, {}, f.officerId)));
    actors.poster = { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.journal.post'], branchContext: context('ALL') };
    const own = await call('poster', 'POST', `/accounting/journal-entries/${draft.id}/post`);
    assert.equal(own.status, 403, own.text.slice(0, 160));
    assert.equal((await call('closer', 'POST', `/accounting/journal-entries/${draft.id}/post`)).status, 403, 'gestionar períodos no asienta');
  });

  await t.test('tablas con empresa bajo FORCE RLS y funciones privilegiadas sin ejecución pública', async () => {
    const open = (await q(f, `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND (c.relname LIKE 'accounting\\_%' OR c.relname LIKE 'fiscal\\_%')
        AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped)
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity)`)).rows;
    assert.deepEqual(open, []);
    const publicExecute = (await q(f, `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prosecdef AND (p.proname LIKE 'accounting%' OR p.proname LIKE 'fiscal%')
        AND has_function_privilege('public', p.oid, 'EXECUTE')`)).rows;
    assert.deepEqual(publicExecute, []);
    const role = (await q(f, `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user`)).rows[0];
    assert.deepEqual(role, { rolsuper: false, rolbypassrls: false });
  });

  // --- C-11: nada de una sucursal ajena llega a quien no tiene acceso a ella. ---
  const currentPeriod = async () => (await q(f, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND period_start <= $2::date AND period_end >= $2::date`,
    [f.tenantId, date])).rows[0].id as string;

  await t.test('C-11: preflight, transiciones y salud son de toda la empresa', async () => {
    const period = await currentPeriod();
    const draftNorth = await runWithBranchContext(f.branchContext, () => journal.createManualEntry(service({
      branchId: north, accountingDate: date, description: 'BorradorNorteC11',
      lines: [{ accountId: expense, debit: '7.00' }, { accountId: cash, credit: '7.00' }] })));
    const soft = await call('periodSelected', 'POST', `/accounting/periods/${period}/soft-close`, { reason: 'Transición C-11' });
    assert.equal(soft.status, 200, soft.text.slice(0, 160));
    const back = await call('periodSelected', 'POST', `/accounting/periods/${period}/soft-reopen`, { reason: 'Transición C-11' });
    assert.equal(back.status, 200, back.text.slice(0, 160));
    const paths = [`/accounting/periods/${period}/preflight`, `/accounting/periods/${period}/transitions`, '/accounting/health'];
    const problems: string[] = [];
    for (const actor of ['limitedOne', 'limitedTwo', 'limitedTwoNorth', 'limitedManager']) {
      for (const path of paths) {
        for (const suffix of ['', `?branchId=${north}`, `?branchId=${f.branchId}`, '?mode=ALL&canViewAll=true']) {
          const out = await call(actor, 'GET', `${path}${suffix}`);
          if (out.status !== 403 || out.json?.code !== 'ACCOUNTING_COMPANY_SCOPE_REQUIRED') problems.push(`${actor} ${path}${suffix}: ${out.status} ${out.text.slice(0, 200)}`);
          for (const secret of [north, draftNorth.id, 'SucursalNorteR02', 'Transición C-11']) {
            if (out.text.includes(secret)) problems.push(`${actor} ${path}${suffix} expone ${secret}`);
          }
        }
      }
    }
    // Quien tiene acceso a todas conserva las tres, con o sin una sucursal seleccionada.
    for (const actor of ['institutional', 'periodSelected']) {
      for (const path of paths) {
        const out = await call(actor, 'GET', path);
        if (out.status !== 200) problems.push(`${actor} ${path}: ${out.status} ${out.text.slice(0, 160)}`);
      }
    }
    const check = (await call('institutional', 'GET', paths[0])).json;
    if (check?.periodId !== period || !Array.isArray(check?.blockers) || typeof check?.canClose !== 'boolean') problems.push(`el preflight institucional cambió: ${JSON.stringify(check)}`);
    const history = (await call('institutional', 'GET', paths[1])).json;
    if (!history?.some((row: { reason: string }) => row.reason === 'Transición C-11')) problems.push('las transiciones institucionales perdieron la historia');
    // Sin permiso contable no responde, ni con acceso a todas las sucursales.
    for (const actor of ['none', 'commercial']) {
      for (const path of paths) {
        const out = await call(actor, 'GET', path);
        if (out.status !== 403) problems.push(`${actor} ${path}: ${out.status}`);
      }
    }
    // Otra empresa no encuentra el período y su salud es la suya.
    for (const path of paths.slice(0, 1)) {
      const out = await call('otherTenant', 'GET', path);
      if (out.status !== 404) problems.push(`otherTenant ${path}: ${out.status}`);
    }
    const foreign = await call('otherTenant', 'GET', paths[1]);
    if (foreign.text.includes('Transición C-11')) problems.push('otra empresa lee las transiciones');
    const foreignHealth = await call('otherTenant', 'GET', '/accounting/health');
    if (foreignHealth.status !== 200 || (mainEntry.posted.entryNumber && foreignHealth.text.includes(`Asiento ${mainEntry.posted.entryNumber} `))) problems.push(`otherTenant health: ${foreignHealth.status}`);
    await runWithBranchContext(f.branchContext, () => journal.cancelManualEntry(service({ reason: 'Fin de la prueba C-11' }, { manualEntryId: draftNorth.id })));
    assert.deepEqual(problems, []);
  });

  await t.test('C-11: operar en una sucursal ajena no cambia ninguna respuesta de un usuario limitado', async () => {
    const period = await currentPeriod();
    const fiscalYear = date.slice(0, 4);
    const params: Record<string, string> = { periodId: period, entryId: mainEntry.posted.journalEntryId, manualEntryId: mainEntry.draft.id, loanId: main.loanId, statement: 'BALANCE_SHEET', report: '606' };
    const fill = (path: string) => path.replace(/:([A-Za-z]+)/g, (_all, name: string) => params[name] ?? '00000000-0000-4000-8000-000000000000');
    const queries = [`?from=${date}&to=${date}&currency=DOP`, `?from=${date}&to=${date}`, `?to=${date}`, `?asOf=${date}`, `?branchId=${f.branchId}&currency=DOP`, `?bankAccountId=${randomUUID()}`, `?format=xlsx&to=${date}`, `?fiscalYear=${fiscalYear}`, `?year=${fiscalYear}&month=${Number(date.slice(5, 7))}`, `?accountId=${expense}&from=${date}&to=${date}`, ''];
    const gets = allRoutes.filter((route) => route.method === 'GET');
    const normalize = (text: string) => text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<ts>');
    const chosen = new Map<string, string>();
    const uncovered: string[] = [];
    const snapshot = async (actor: string) => {
      const answers = new Map<string, { status: number; text: string }>();
      for (const route of gets) {
        let url = chosen.get(`${actor} ${route.path}`);
        if (!url) {
          for (const query of queries) {
            url = `${fill(route.path)}${query}`;
            const probe = await call(actor, 'GET', url);
            if (probe.status !== 400) break;
          }
          chosen.set(`${actor} ${route.path}`, url!);
        }
        const out = await call(actor, 'GET', url!);
        if (out.status === 400 || out.status === 500) uncovered.push(`${actor} ${route.path}: ${out.status} ${out.text.slice(0, 100)}`);
        answers.set(route.path, { status: out.status, text: normalize(out.text) });
      }
      return answers;
    };
    const limited = ['limitedOne', 'limitedTwo', 'limitedTwoNorth'] as const;
    const take = async () => Object.fromEntries(await Promise.all(limited.map(async (actor) => [actor, await snapshot(actor)] as const))) as Record<typeof limited[number], Awaited<ReturnType<typeof snapshot>>>;
    const before = await take();
    const southNumber = `C11-SUR-${randomUUID().slice(0, 6)}`;
    const southLoan = await seedLoan(south, southNumber, null);
    await manual(south, 'AsientoSurC11');
    const southPaid = await invoke(postPayments, ownerRequest(south, {
      loanId: southLoan.loanId, amount: 55, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
      collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: `TRX-${randomUUID().slice(0, 8)}` }));
    assert.ok([200, 201].includes(southPaid.status), JSON.stringify(southPaid.body));
    const draftSouth = await runWithBranchContext(f.branchContext, () => journal.createManualEntry(service({
      branchId: south, accountingDate: date, description: 'BorradorSurC11',
      lines: [{ accountId: expense, debit: '3.00' }, { accountId: cash, credit: '3.00' }] })));
    const after = await take();
    await runWithBranchContext(f.branchContext, () => journal.cancelManualEntry(service({ reason: 'Fin de la prueba C-11' }, { manualEntryId: draftSouth.id })));
    const leaks: string[] = [];
    let compared = 0;
    for (const actor of limited) {
      for (const route of gets) {
        const a = before[actor].get(route.path)!; const b = after[actor].get(route.path)!;
        if (a.status === 200) compared += 1;
        for (const secret of [south, southNumber, 'AsientoSurC11', 'BorradorSurC11', 'SucursalSurC11']) {
          if (b.text.includes(secret)) leaks.push(`${actor} ${route.path} expone ${secret}`);
        }
        // El XLSX lleva su fecha de creación dentro del zip: su contenido es el del estado JSON, que sí se compara.
        const binary = route.path.endsWith('/export');
        if (a.status !== b.status || (!binary && a.text !== b.text)) leaks.push(`${actor} ${route.path} cambió: ${a.status}->${b.status} ${firstDifference(a.text, b.text)}`);
      }
    }
    // La conciliación de caja solo presenta sucursales propias, no una validación global.
    for (const [actor, expected] of [['limitedOne', [f.branchId]], ['limitedTwo', [f.branchId]], ['limitedTwoNorth', [north]]] as const) {
      const cashReport = await call(actor, 'GET', '/accounting/reports/cash-reconciliation');
      const seen = [...new Set((cashReport.json?.custodies ?? []).map((row: { branchId: string }) => row.branchId))];
      if (JSON.stringify(seen) !== JSON.stringify(expected) || cashReport.json?.inTransit?.length) leaks.push(`${actor} caja: sucursales ${JSON.stringify(seen)}, en tránsito ${JSON.stringify(cashReport.json?.inTransit)}`);
    }
    const allowedOther = await call('limitedTwo', 'GET', `/accounting/reports/cash-reconciliation?branchId=${north}`);
    if (allowedOther.status !== 200 || allowedOther.json?.custodies?.some((row: { branchId: string }) => row.branchId !== north)) leaks.push(`filtro permitido: ${allowedOther.status}`);
    for (const actor of ['limitedOne', 'limitedTwo']) {
      for (const path of ['cash-reconciliation', 'loans-reconciliation']) {
        const denied = await call(actor, 'GET', `/accounting/reports/${path}?branchId=${south}`);
        if (denied.status !== 403) leaks.push(`${actor} ${path} con sucursal ajena: ${denied.status}`);
      }
    }
    const everything = await call('institutional', 'GET', '/accounting/reports/cash-reconciliation');
    const whole = new Set((everything.json?.custodies ?? []).map((row: { branchId: string }) => row.branchId));
    if (![f.branchId, north, south].every((branch) => whole.has(branch))) leaks.push('quien tiene acceso a todas perdió sucursales en la conciliación de caja');
    if (!Array.isArray(everything.json?.inTransit)) leaks.push('quien tiene acceso a todas perdió el efectivo en tránsito');
    console.log(`C-11 no interferencia: ${gets.length} rutas GET, ${compared} respuestas 200 comparadas; sin cubrir: ${[...new Set(uncovered)].length}`);
    for (const line of new Set(uncovered)) console.log(`C-11 sin cubrir: ${line}`);
    assert.deepEqual(leaks, []);
  });

  await t.test('cerrar o reabrir un período exige acceso a todas las sucursales, también en blando', async () => {
    const period = (await q(f, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND period_start <= $2::date AND period_end >= $2::date`,
      [f.tenantId, date])).rows[0].id as string;
    const state = async () => (await q(f, `SELECT p.status, (SELECT count(*)::int FROM accounting_period_transitions t
        WHERE t.tenant_id=p.tenant_id AND t.period_id=p.id) AS transitions
      FROM accounting_periods p WHERE p.tenant_id=$1 AND p.id=$2`, [f.tenantId, period])).rows[0];
    const before = await state();
    for (const action of ['close', 'soft-close']) {
      const denied = await call('periodBranch', 'POST', `/accounting/periods/${period}/${action}`, { reason: 'Cierre desde una sucursal' });
      assert.equal(denied.status, 403, `${action}: ${denied.text.slice(0, 160)}`);
      assert.equal(denied.json.code, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED');
    }
    assert.deepEqual(await state(), before, 'el rechazo no cambia el período ni deja transición');
    // Tener una sucursal seleccionada no limita a quien tiene acceso a todas.
    const soft = await call('periodSelected', 'POST', `/accounting/periods/${period}/soft-close`, { reason: 'Cierre blando de empresa' });
    assert.equal(soft.status, 200, soft.text.slice(0, 160));
    const softDenied = await call('periodBranch', 'POST', `/accounting/periods/${period}/soft-reopen`, { reason: 'Reapertura desde una sucursal' });
    assert.equal(softDenied.status, 403, `soft-reopen: ${softDenied.text.slice(0, 160)}`);
    assert.equal(softDenied.json.code, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED');
    assert.equal((await state()).status, 'SOFT_CLOSED');
    const reopened = await call('periodSelected', 'POST', `/accounting/periods/${period}/soft-reopen`, { reason: 'Reapertura de prueba' });
    assert.equal(reopened.status, 200, reopened.text.slice(0, 160));
    const closed = await call('closer', 'POST', `/accounting/periods/${period}/close`, { reason: 'Cierre de empresa' });
    assert.equal(closed.status, 200, closed.text.slice(0, 160));
    const reopenDenied = await call('periodBranch', 'POST', `/accounting/periods/${period}/reopen`, { reason: 'Reapertura desde una sucursal' });
    assert.equal(reopenDenied.status, 403, `reopen: ${reopenDenied.text.slice(0, 160)}`);
    assert.equal(reopenDenied.json.code, 'ACCOUNTING_COMPANY_SCOPE_REQUIRED');
    assert.equal((await state()).status, 'CLOSED');
    const reopenedAll = await call('periodSelected', 'POST', `/accounting/periods/${period}/reopen`, { reason: 'Reapertura de empresa' });
    assert.equal(reopenedAll.status, 200, reopenedAll.text.slice(0, 160));
  });
});
