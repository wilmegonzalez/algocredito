import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type Request, type Response, type Router } from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { fakeRequest, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { assertSchemaIncludes } from './helpers/schema-version.js';

/**
 * C-12: quién cerró o reabrió un período y con qué motivo es de toda la empresa.
 * Un usuario limitado a algunas sucursales ve el período y su estado, que necesita
 * para asentar, pero no a la persona ni el motivo, por ninguna ruta de lectura.
 * HTTP real, PostgreSQL desechable y rol sin BYPASSRLS.
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const REASONS = {
  month: 'ZZMOTIVOMES cierre de marzo',
  soft: 'ZZMOTIVOBLANDO revisión de diciembre',
  softUndo: 'ZZMOTIVODESHACER corrección del cierre blando',
  reopen: 'ZZMOTIVOREAPERTURA ajuste autorizado',
  year: 'ZZMOTIVOANUAL aprobado por la gerencia',
  yearAgain: 'ZZMOTIVOANUALDOS con el ajuste',
  yearReversal: 'ZZMOTIVOREVERSOANUAL auditoría externa'
};
const CLOSER_NAME = 'ZZActorDeCierres';
const LIMITED_READS = ['accounting.view', 'accounting.export', 'fiscal.view', 'fiscal.reports.export', 'payroll.view', 'clients.view', 'audit.view'];
const SAFE_PERIOD_KEYS = ['fiscalYear', 'id', 'periodEnd', 'periodStart', 'status'];

type Route = { method: string; path: string };
const routesOf = (router: Router): Route[] => (router as unknown as {
  stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }>
}).stack.filter((layer) => layer.route).flatMap((layer) => Object.keys(layer.route!.methods)
  .filter((method) => layer.route!.methods[method])
  .map((method) => ({ method: method.toUpperCase(), path: layer.route!.path })));

test('PostgreSQL: C-12 privacidad de los cierres contables', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { accountingRouter } = await import('../src/modules/accounting/accounting.routes.js');
  const { accountingCloseRouter } = await import('../src/modules/accounting-close/accounting-close.routes.js');
  const { financialReportingRouter } = await import('../src/modules/financial-reporting/financial-reporting.routes.js');
  const { fiscalRouter } = await import('../src/modules/fiscal/fiscal.routes.js');
  const { auditRouter } = await import('../src/modules/audit/audit.routes.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const { postPayments } = await import('../src/modules/payments/payment-registration.service.js');
  const { postLoanDisbursement } = await import('../src/modules/loans/loans.service.js');

  let f: CashFixture;
  let g: CashFixture;
  let north: string;
  const closerId = randomUUID();
  const closerEmail = `zzactor-${closerId.slice(0, 8)}@example.test`;
  const setup = await pool.connect();
  try {
    await assertSchemaIncludes(setup, 186);
    f = await seedCashTenant(setup, { label: 'C-12 A' });
    g = await seedCashTenant(setup, { label: 'C-12 B' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'SucursalNorteC12', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;
    await setup.query(
      `INSERT INTO users (id, name, username, email, password_hash) VALUES ($1, $2, $3, $4, 'integration-test')`,
      [closerId, CLOSER_NAME, `zzactor-${closerId.slice(0, 8)}`, closerEmail]);
    await setup.query(
      `INSERT INTO memberships (tenant_id, user_id, role, role_id)
       SELECT tenant_id, $2, role, role_id FROM memberships WHERE tenant_id = $1 AND user_id = $3`,
      [f.tenantId, closerId, f.officerId]);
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
  const accountId = async (code: string) => (await q(f,
    'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
  const today = (await q(f, `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`,
    [f.tenantId])).rows[0].d as string;
  const Y = Number(today.slice(0, 4)) - 1;
  const service = (body: unknown, params: Record<string, string> = {}, actor = f.ownerId) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as any;
    value.query = {}; value.get = (name: string) => name.toLowerCase() === 'idempotency-key' ? randomUUID() : undefined;
    return value as Request;
  };
  const manual = async (branchId: string, accountingDate: string, description: string, lines: Array<{ code: string; debit?: string; credit?: string }>) => {
    const draft = await runWithBranchContext(f.branchContext, async () => journal.createManualEntry(service({
      branchId, accountingDate, description,
      lines: await Promise.all(lines.map(async (line) => ({ accountId: await accountId(line.code), debit: line.debit ?? '0', credit: line.credit ?? '0' })))
    })));
    return runWithBranchContext(f.branchContext, () => journal.postManualEntry(service({}, { manualEntryId: draft.id }, f.officerId)));
  };
  await manual(f.branchId, `${Y}-03-10`, 'Ingreso C-12', [{ code: '1101', debit: '500' }, { code: '4990', credit: '500' }]);
  await manual(north, `${Y}-03-11`, 'Gasto norte C-12', [{ code: '5300', debit: '100' }, { code: '2320', credit: '100' }]);

  // Un préstamo desembolsado y cobrado: la huella financiera tiene que comparar filas reales.
  const invoke = async (handler: any, req: Request) => {
    let status = 200; let body: any; let failure: unknown;
    const res = { status(value: number) { status = value; return this; }, json(value: unknown) { body = value; return this; } } as unknown as Response;
    await handler(req, res, (error?: unknown) => { failure = error; });
    if (failure) throw failure;
    return { status, body };
  };
  const ownerRequest = (body: Record<string, unknown>, params: Record<string, string> = {}, key?: string) => ({
    query: {}, params, body, headers: {}, get: (name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined,
    auth: { userId: f.ownerId, tenantId: f.tenantId, membershipId: randomUUID(), sessionId: randomUUID(), role: 'OWNER', roleId: randomUUID(), roleCode: 'OWNER',
      roleName: 'Propietario', permissions: ['*'], authVersion: 1, requiresPasswordChange: false, email: 'owner@example.test', sessionDurationMinutes: 240, cnf: { jkt: 'test' } },
    branchContext: { ...f.branchContext, mode: 'BRANCH', branchId: f.branchId, canViewAll: true, allowedBranchIds: [f.branchId, north] }
  }) as unknown as Request;
  const clientId = randomUUID();
  const loanId = randomUUID();
  await q(f, `INSERT INTO clients (id, tenant_id, first_name, last_name, phone, created_by, reviewed_by, reviewed_at,
      approval_status, status, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
    VALUES ($1,$2,'Cliente','C-12','8095550112',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}'::jsonb,$5,$5)`,
  [clientId, f.tenantId, f.ownerId, f.policyVersionId, f.branchId]);
  await q(f, `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
      installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status, created_by,
      approved_at, approved_by, charges, policy_version_id, policy_snapshot, product_snapshot, origin_branch_id, servicing_branch_id)
    VALUES ($1,$2,$3,$4,'DOP',1000,24,4,'MONTHLY',((CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date + interval '1 month')::date,
      0,1000,'READY_FOR_DISBURSEMENT',$5,CURRENT_TIMESTAMP,$5,'[]'::jsonb,$6,'{}'::jsonb,'{}'::jsonb,$7,$7)`,
  [loanId, f.tenantId, clientId, `C12-${loanId.slice(0, 6)}`, f.ownerId, f.policyVersionId, f.branchId]);
  const disbursed = await invoke(postLoanDisbursement, ownerRequest({ expectedLoanId: loanId, reason: 'Desembolso C-12', method: 'TRANSFER' }, { id: loanId }, randomUUID()));
  assert.equal(disbursed.status, 201, JSON.stringify(disbursed.body));
  await q(f, `UPDATE loans SET total_payable = c.total, total_interest = c.interest
    FROM (SELECT sum(total_amount) AS total, sum(interest_amount) AS interest FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND is_active) c
    WHERE tenant_id=$1 AND id=$2`, [f.tenantId, loanId]);
  const paid = await invoke(postPayments, ownerRequest({ loanId, amount: 100, paymentDate: new Date().toISOString(), method: 'TRANSFER', paymentType: 'INSTALLMENT',
    collectorIsRecorder: true, idempotencyKey: randomUUID(), reference: `TRX-${randomUUID().slice(0, 8)}` }));
  assert.ok([200, 201].includes(paid.status), JSON.stringify(paid.body));

  // --- Servidor con la identidad de cada prueba, sin sesión ni DPoP. ---------
  const everywhere = { mode: 'ALL', branchId: null, canViewAll: true, allowedBranchIds: [f.branchId, north], branches: [] };
  const one = { mode: 'BRANCH', branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId], branches: [] };
  const actors: Record<string, { tenantId: string; userId: string; permissions: string[]; branchContext: any }> = {
    setup: { tenantId: f.tenantId, userId: f.ownerId, permissions: ['accounting.year_close', 'accounting.export'], branchContext: everywhere },
    closer: { tenantId: f.tenantId, userId: closerId, permissions: ['accounting.view', 'accounting.period.manage', 'accounting.period.reopen', 'accounting.year_close'], branchContext: everywhere },
    none: { tenantId: f.tenantId, userId: f.cashierId, permissions: [], branchContext: everywhere },
    commercial: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['clients.view', 'loans.view', 'reports.view', 'payments.view'], branchContext: everywhere },
    limitedOne: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: one },
    limitedTwo: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: { mode: 'BRANCH', branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId, north], branches: [] } },
    limitedTwoNorth: { tenantId: f.tenantId, userId: f.officerId, permissions: LIMITED_READS, branchContext: { mode: 'BRANCH', branchId: north, canViewAll: false, allowedBranchIds: [f.branchId, north], branches: [] } },
    limitedManager: { tenantId: f.tenantId, userId: f.officerId, permissions: [...LIMITED_READS, 'accounting.period.manage', 'accounting.period.reopen', 'accounting.year_close'], branchContext: one },
    preparer: { tenantId: f.tenantId, userId: f.cashierId, permissions: ['accounting.view', 'accounting.journal.create'], branchContext: one },
    poster: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.journal.post'], branchContext: one },
    institutional: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view'], branchContext: everywhere },
    institutionalAudit: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'accounting.export', 'audit.view'], branchContext: everywhere },
    institutionalSelected: { tenantId: f.tenantId, userId: f.officerId, permissions: ['accounting.view', 'audit.view'], branchContext: { ...everywhere, mode: 'BRANCH', branchId: north } },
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
  app.use('/api', accountingRouter, accountingCloseRouter, financialReportingRouter, fiscalRouter, auditRouter);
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
        [f, g].flatMap((fixture) => [fixture.ownerId, fixture.officerId, fixture.cashierId]).concat(closerId));
    } finally { await pool.end(); }
  });

  // --- La historia que no debe salir: cierres, reaperturas y cierre anual. ---
  const periodOf = async (date: string) => {
    const found = (await q(f, `SELECT id FROM accounting_periods WHERE tenant_id=$1 AND $2::date BETWEEN period_start AND period_end`, [f.tenantId, date])).rows[0];
    if (found) return found.id as string;
    return (await withTenant(f.tenantId, (client) => client.query(`SELECT period_id AS id FROM accounting_period_for_date_124($1, $2::date)`, [f.tenantId, date]))).rows[0].id as string;
  };
  const ok = (out: { status: number; text: string }, what: string) => assert.ok(out.status >= 200 && out.status < 300, `${what}: ${out.status} ${out.text.slice(0, 200)}`);
  ok(await call('setup', 'PUT', '/accounting/year-end/settings', { resultAccountId: await accountId('3400'), retainedEarningsAccountId: await accountId('3300') }), 'cuentas de cierre');
  const march = await periodOf(`${Y}-03-10`);
  ok(await call('closer', 'POST', `/accounting/periods/${march}/close`, { reason: REASONS.month }), 'cierre del mes');
  const preview = (await call('closer', 'GET', `/accounting/year-end/preview?fiscalYear=${Y}`)).json;
  const december = await periodOf(`${Y}-12-31`);
  ok(await call('closer', 'POST', `/accounting/periods/${december}/soft-close`, { reason: REASONS.soft }), 'cierre blando');
  const closedYear = await call('closer', 'POST', '/accounting/year-end/closes', { fiscalYear: Y, reason: REASONS.year });
  ok(closedYear, `cierre anual ${JSON.stringify(preview?.blockers)}`);
  ok(await call('closer', 'POST', `/accounting/year-end/closes/${closedYear.json.id}/reverse`, { reason: REASONS.yearReversal }), 'reverso del cierre anual');
  ok(await call('closer', 'POST', '/accounting/year-end/closes', { fiscalYear: Y, reason: REASONS.yearAgain }), 'segundo cierre anual');
  const current = await periodOf(today);
  ok(await call('closer', 'POST', `/accounting/periods/${current}/soft-close`, { reason: REASONS.soft }), 'cierre blando actual');
  ok(await call('closer', 'POST', `/accounting/periods/${current}/soft-reopen`, { reason: REASONS.softUndo }), 'deshacer cierre blando');
  ok(await call('closer', 'POST', `/accounting/periods/${current}/close`, { reason: REASONS.month }), 'cierre actual');
  ok(await call('closer', 'POST', `/accounting/periods/${current}/reopen`, { reason: REASONS.reopen }), 'reapertura');

  const secrets = [...Object.values(REASONS), CLOSER_NAME, closerId, closerEmail];
  // Huella de lo financiero guardado: consultar y filtrar no puede cambiar ninguna fila.
  const fingerprint = () => runWithBranchContext(everywhere as never, () => withTenant(f.tenantId, async (client) => {
    const prints: Record<string, string> = {};
    for (const table of ['accounting_periods', 'accounting_period_transitions', 'accounting_fiscal_year_closes',
      'accounting_events', 'accounting_journal_entries', 'accounting_journal_lines', 'loans', 'installments', 'payments',
      'payment_allocations', 'cash_sessions', 'cash_movements', 'roles', 'memberships']) {
      prints[table] = (await client.query(`SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS print FROM ${table} t WHERE tenant_id = $1`, [f.tenantId])).rows[0].print;
    }
    prints.closingAudit = (await client.query(`SELECT count(*) || ':' || md5(string_agg(a::text, '|' ORDER BY a.id)) AS print FROM audit_logs a
       WHERE tenant_id = $1 AND entity_type IN ('accounting-period', 'accounting-fiscal-year-close')`, [f.tenantId])).rows[0].print;
    return prints;
  }));
  const limited = ['limitedOne', 'limitedTwo', 'limitedTwoNorth', 'limitedManager'];
  const allGets = [accountingRouter, accountingCloseRouter, financialReportingRouter, fiscalRouter, auditRouter]
    .flatMap(routesOf).filter((route) => route.method === 'GET');

  await t.test('la lista de períodos solo entrega lo necesario a un usuario limitado', async () => {
    const full = (await call('institutional', 'GET', '/accounting/periods')).json as Array<Record<string, unknown>>;
    assert.ok(full.length >= 3);
    for (const actor of limited) {
      for (const suffix of ['', `?branchId=${north}`, '?mode=ALL&canViewAll=true', '?details=true&includeActors=1']) {
        const out = await call(actor, 'GET', `/accounting/periods${suffix}`);
        assert.equal(out.status, 200, out.text.slice(0, 160));
        for (const secret of secrets) assert.ok(!out.text.includes(secret), `${actor}${suffix} expone ${secret}`);
        for (const row of out.json as Array<Record<string, unknown>>) {
          assert.deepEqual(Object.keys(row).sort(), SAFE_PERIOD_KEYS, `${actor}${suffix}`);
        }
        // El estado es el mismo que ve quien tiene acceso a todas: hace falta para asentar.
        assert.deepEqual((out.json as Array<Record<string, unknown>>).map((row) => [row.id, row.status]), full.map((row) => [row.id, row.status]));
      }
    }
  });

  await t.test('quien tiene acceso a todas conserva actor y motivo, también con una sucursal seleccionada', async () => {
    for (const actor of ['institutional', 'institutionalSelected', 'closer']) {
      const rows = (await call(actor, 'GET', '/accounting/periods')).json as Array<Record<string, any>>;
      const closed = rows.find((row) => row.id === march)!;
      assert.equal(closed.status, 'CLOSED');
      assert.equal(closed.closedBy, CLOSER_NAME);
      assert.equal(closed.closedByUserId, closerId);
      assert.equal(closed.closedReason, REASONS.month);
      const soft = rows.find((row) => row.id === december)!;
      assert.equal(soft.softClosedBy, CLOSER_NAME);
      assert.equal(soft.softClosedReason, REASONS.soft);
      assert.equal(rows.find((row) => row.id === current)!.reopenCount, 1);
    }
  });

  await t.test('sin permiso contable no responde y otra empresa no ve nada', async () => {
    for (const actor of ['none', 'commercial']) assert.equal((await call(actor, 'GET', '/accounting/periods')).status, 403);
    const foreign = await call('otherTenant', 'GET', '/accounting/periods');
    assert.equal(foreign.status, 200);
    for (const secret of [...secrets, march, december, current]) assert.ok(!foreign.text.includes(secret), `otra empresa ve ${secret}`);
  });

  await t.test('el cierre anual sigue en los libros, sin su autor ni el motivo', async () => {
    const book = (actor: string) => call(actor, 'GET', `/accounting/journal?from=${Y}-01-01&to=${today}&currency=DOP&limit=200`);
    const closingOf = (out: { json: any }) => (out.json.entries as Array<Record<string, any>>)
      .filter((entry) => entry.sourceType === 'accounting_year_close');
    const full = closingOf(await book('institutional'));
    const reversal = full.find((entry) => String(entry.description).includes(REASONS.yearReversal));
    assert.ok(reversal, 'quien tiene acceso a todas conserva el motivo del reverso');
    assert.equal(reversal!.createdBy, CLOSER_NAME);
    const limitedRows = closingOf(await book('limitedOne'));
    assert.deepEqual(limitedRows.map((entry) => [entry.id, entry.status, entry.amount, entry.lines]),
      full.map((entry) => [entry.id, entry.status, entry.amount, entry.lines]), 'mismos asientos e importes');
    for (const entry of limitedRows) {
      assert.equal(entry.createdBy, null);
      assert.equal(entry.createdByUserId, null);
      assert.equal(entry.postedBy, null);
      assert.equal(entry.postedByUserId, null);
      assert.ok(!String(entry.description).includes(':'), String(entry.description));
    }
    assert.ok(limitedRows.some((entry) => entry.description === `Reverso de Cierre del ejercicio ${Y}`));
    // Los demás asientos conservan su autor y descripción.
    const others = ((await book('limitedOne')).json.entries as Array<Record<string, any>>).filter((entry) => entry.sourceType !== 'accounting_year_close');
    assert.ok(others.some((entry) => entry.description === 'Ingreso C-12' && entry.createdBy === 'Propietario'));
  });

  await t.test('las exportaciones no llevan el motivo a un usuario limitado', async () => {
    const xlsx = async (actor: string) => {
      const response = await fetch(`${base}/accounting/financial-statements/JOURNAL/export?from=${Y}-01-01&to=${today}&format=xlsx`, { headers: { 'x-test-actor': actor } });
      assert.equal(response.status, 200, actor);
      return strFromU8(unzipSync(new Uint8Array(await response.arrayBuffer()))['xl/worksheets/sheet1.xml']!);
    };
    assert.ok((await xlsx('institutionalAudit')).includes(REASONS.yearReversal), 'el archivo de quien tiene acceso a todas conserva el motivo');
    const sheet = await xlsx('limitedOne');
    assert.ok(sheet.includes(`Reverso de Cierre del ejercicio ${Y}`), 'el asiento sigue en el archivo');
    for (const secret of secrets) assert.ok(!sheet.includes(secret), `el Excel expone ${secret}`);
    const batch = await call('limitedOne', 'POST', '/accounting/exports', { branchId: f.branchId, from: `${Y}-01-01`, to: today, currency: 'DOP', format: 'CSV' });
    ok(batch, 'lote de exportación');
    const csv = await call('limitedOne', 'GET', `/accounting/exports/${batch.json.id}/download`);
    assert.equal(csv.status, 200, csv.text.slice(0, 160));
    assert.ok(csv.text.includes(`Reverso de Cierre del ejercicio ${Y}`), csv.text.slice(0, 300));
    for (const secret of secrets) assert.ok(!csv.text.includes(secret), `el CSV expone ${secret}`);
    const fullCsv = await call('institutionalAudit', 'GET', `/accounting/exports/${batch.json.id}/download`);
    assert.ok(fullCsv.text.includes(REASONS.yearReversal));
  });

  await t.test('la bitácora: los cierres son de quien tiene acceso a todas', async () => {
    const full = await call('institutionalAudit', 'GET', '/audit-logs?limit=100');
    assert.equal(full.status, 200, full.text.slice(0, 200));
    assert.ok(full.json.items.some((item: any) => item.actorName === CLOSER_NAME && item.metadata?.reason === REASONS.reopen), 'la historia sigue completa');
    // Filtrar por entidad: las contables llevan guion. Con acceso a todas filtra; sin él, no abre nada.
    const byEntity = await call('institutionalAudit', 'GET', '/audit-logs?entityType=accounting-period&limit=100');
    assert.equal(byEntity.status, 200, byEntity.text.slice(0, 200));
    assert.ok(byEntity.json.items.length >= 5, `eventos: ${byEntity.json.items.length}`);
    assert.ok(byEntity.json.items.every((item: any) => item.entityType === 'accounting-period'));
    const otherEntity = await call('limitedOne', 'GET', '/audit-logs?entityType=accounting-manual-entry&limit=100');
    assert.equal(otherEntity.status, 200, otherEntity.text.slice(0, 200));
    assert.ok(otherEntity.json.items.length >= 1, 'el filtro sirve para lo que sí puede ver');
    assert.equal((await call('limitedOne', 'GET', '/audit-logs?action=FISCAL_IR2_LINE_CREATED')).status, 200);
    // El filtro no cambia la autorización ni valida menos: sin permiso sigue 403; otra empresa no ve nada; lo inválido, 400.
    assert.equal((await call('commercial', 'GET', '/audit-logs?entityType=accounting-period')).status, 403);
    const foreignEntity = await call('otherTenant', 'GET', '/audit-logs?entityType=accounting-period&limit=100');
    assert.equal(foreignEntity.status, 200);
    assert.equal(foreignEntity.json.items.length, 0, 'otra empresa no ve estos cierres');
    for (const bad of ["entityType=a'b", 'entityType=a%20b', 'entityType=Loan', 'action=a_b', 'action=A-B']) {
      assert.equal((await call('institutionalAudit', 'GET', `/audit-logs?${bad}`)).status, 400, bad);
    }
    const selected = await call('institutionalSelected', 'GET', '/audit-logs?limit=100');
    assert.ok(selected.json.items.some((item: any) => item.metadata?.reason === REASONS.reopen), 'una sucursal seleccionada no quita el alcance');
    for (const actor of limited) {
      for (const path of ['/audit-logs?limit=100', '/audit-logs?entityType=accounting-period&limit=100', '/audit-logs?entityType=accounting-fiscal-year-close&limit=100', '/audit-logs?action=ACCOUNTING_PERIOD_CLOSED', '/audit-logs?action=ACCOUNTING_FISCAL_YEAR_CLOSED',
        `/audit-logs?actorId=${closerId}`, `/audit-logs?search=${CLOSER_NAME}`, `/audit-logs?search=${march}`, `/audit-logs?branchId=${north}&limit=100`]) {
        const out = await call(actor, 'GET', path);
        assert.equal(out.status, 200, `${actor} ${path}: ${out.text.slice(0, 160)}`);
        assert.equal(out.json.items.filter((item: any) => item.entityType === 'accounting-period' || item.entityType === 'accounting-fiscal-year-close').length, 0, `${actor} ${path}`);
        // Pedir a una persona por su id devuelve su ficha: no dice que cerrara nada.
        const body = JSON.stringify({ ...out.json, actor: null });
        for (const secret of secrets) assert.ok(!body.includes(secret), `${actor} ${path} expone ${secret}`);
      }
      // El resto de la bitácora sigue disponible y sus opciones no delatan los cierres.
      const rest = await call(actor, 'GET', '/audit-logs?limit=100');
      assert.ok(rest.json.items.some((item: any) => item.action === 'ACCOUNTING_MANUAL_ENTRY_POSTED'), `${actor} perdió el resto de la bitácora`);
      assert.ok(!rest.text.includes('ACCOUNTING_PERIOD_CLOSED') && !rest.text.includes('accounting-period'), `${actor}: las opciones delatan los cierres`);
    }
    assert.equal((await call('commercial', 'GET', '/audit-logs')).status, 403);
    const foreign = await call('otherTenant', 'GET', '/audit-logs?limit=100');
    for (const secret of secrets) assert.ok(!foreign.text.includes(secret), `otra empresa ve ${secret}`);
  });

  await t.test('asentar sigue igual: abierto se puede y cerrado se rechaza sin decir quién ni por qué', async () => {
    const lines = [{ accountId: await accountId('5300'), debit: '5', credit: '0' }, { accountId: await accountId('1101'), debit: '0', credit: '5' }];
    const open = await call('preparer', 'POST', '/accounting/journal-entries', { branchId: f.branchId, accountingDate: today, description: 'Ajuste C-12', lines });
    ok(open, 'borrador en período abierto');
    ok(await call('poster', 'POST', `/accounting/journal-entries/${open.json.id}/post`), 'asiento en período abierto');
    const closedDraft = await call('preparer', 'POST', '/accounting/journal-entries', { branchId: f.branchId, accountingDate: `${Y}-03-20`, description: 'Ajuste tardío C-12', lines });
    const refused = closedDraft.status >= 400 ? closedDraft : await call('poster', 'POST', `/accounting/journal-entries/${closedDraft.json.id}/post`);
    assert.ok(refused.status >= 400 && refused.status < 500, `${refused.status} ${refused.text.slice(0, 200)}`);
    for (const secret of secrets) assert.ok(!refused.text.includes(secret), `el rechazo expone ${secret}`);
  });

  await t.test('consultar no toca lo guardado: motivos, actores e historia siguen íntegros', async () => {
    const stored = (await q(f, `SELECT closed_by, closed_reason FROM accounting_periods WHERE tenant_id=$1 AND id=$2`, [f.tenantId, march])).rows[0];
    assert.deepEqual([stored.closed_by, stored.closed_reason], [closerId, REASONS.month]);
    const history = (await q(f, `SELECT reason FROM accounting_period_transitions WHERE tenant_id=$1 AND period_id=$2 ORDER BY created_at`, [f.tenantId, current])).rows.map((row: any) => row.reason);
    for (const reason of [REASONS.soft, REASONS.softUndo, REASONS.month, REASONS.reopen]) assert.ok(history.includes(reason), reason);
    const reversal = (await q(f, `SELECT description FROM accounting_journal_entries WHERE tenant_id=$1 AND source_type='accounting_year_close' AND description LIKE '%' || $2`, [f.tenantId, REASONS.yearReversal])).rows;
    assert.equal(reversal.length, 2, 'los dos reversos conservan su motivo');
    const audited = (await q(f, `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND entity_type IN ('accounting-period', 'accounting-fiscal-year-close') AND user_id=$2`, [f.tenantId, closerId])).rows[0].n;
    assert.ok(audited >= 8, `eventos de cierre auditados: ${audited}`);
  });

  await t.test('ninguna ruta de lectura revela a un usuario limitado quién cerró ni por qué', async () => {
    const entryId = ((await call('institutional', 'GET', `/accounting/entries?sourceType=accounting_year_close&from=${Y}-01-01&to=${today}`)).json as Array<Record<string, string>>)
      .find((entry) => entry.description.includes(REASONS.yearReversal))!.id;
    const resultAccount = await accountId('3400');
    const params: Record<string, string> = { periodId: march, report: '606', userId: closerId, entryId, accountId: resultAccount };
    const fill = (path: string) => path.replace(/:([A-Za-z]+)/g, (_all, name: string) => params[name] ?? '00000000-0000-4000-8000-000000000000');
    const range = `from=${Y}-01-01&to=${today}`;
    const queries = [`?accountId=${resultAccount}&${range}&currency=DOP&limit=200`, `?${range}&currency=DOP`, `?${range}`, `?bankAccountId=${randomUUID()}`, `?branchId=${f.branchId}&${range}`, `?branchId=${f.branchId}&currency=DOP`, `?to=${today}`, `?asOf=${today}`, `?fiscalYear=${Y}`, `?year=${Y}&month=12`, ''];
    const expanded = allGets.flatMap((route) => {
      if (route.path.includes('/lines/:lineId')) return [route.path.replace(':statement', 'BALANCE_SHEET')];
      return route.path.includes(':statement')
        ? ['BALANCE_SHEET', 'JOURNAL', 'GENERAL_LEDGER'].map((statement) => route.path.replace(':statement', statement))
        : [route.path];
    });
    const leaks: string[] = [];
    const uncovered = new Set<string>();
    let compared = 0;
    const before = await fingerprint();
    for (const table of ['accounting_periods', 'accounting_period_transitions', 'accounting_fiscal_year_closes', 'accounting_events', 'accounting_journal_entries',
      'accounting_journal_lines', 'loans', 'installments', 'payments', 'payment_allocations', 'roles', 'memberships', 'closingAudit']) {
      assert.ok(!before[table]!.startsWith('0:'), `la huella de ${table} compararía vacío con vacío`);
    }
    for (const actor of limited) {
      for (const path of expanded) {
        let answered = false;
        for (const query of queries) {
          const out = await call(actor, 'GET', `${fill(path)}${query}`);
          if (out.status === 400 || out.status === 422) continue;
          answered = true;
          if (out.status === 200) compared += 1;
          // Esta ruta pide a una persona por su id: devolver su ficha no dice que cerrara nada.
          const body = path === '/users/:userId/audit-logs' && out.json ? JSON.stringify({ ...out.json, actor: null }) : out.text;
          for (const secret of secrets) {
            if (body.includes(secret)) leaks.push(`${actor} ${path}${query} expone ${secret}`);
          }
        }
        if (!answered) uncovered.add(`${path}: ${(await call(actor, 'GET', `${fill(path)}${queries[1]}`)).text.slice(0, 120)}`);
      }
    }
    assert.deepEqual(await fingerprint(), before, 'las lecturas no cambian ninguna fila financiera');
    console.log(`C-12 barrido: ${expanded.length} rutas GET, ${compared} respuestas 200; sin cubrir: ${[...uncovered].join(', ') || 'ninguna'}`);
    assert.deepEqual([...new Set(leaks)], []);
    // Mismos filtros, mismas cifras: el recorte no toca importes ni saldos.
    const ledger = (actor: string) => call(actor, 'GET', `/accounting/financial-statements/GENERAL_LEDGER?accountId=${resultAccount}&branchId=${f.branchId}&${range}&currency=DOP&limit=200`);
    const figures = (out: { json: any }) => out.json.rows.map((row: any) => [row.lineId, row.debit, row.credit, row.runningBalance, row.operationType]);
    const limitedLedger = await ledger('limitedOne');
    assert.equal(limitedLedger.status, 200, limitedLedger.text.slice(0, 160));
    assert.ok(limitedLedger.json.rows.length > 0, 'el mayor tiene líneas del cierre anual');
    assert.deepEqual(figures(limitedLedger), figures(await ledger('institutional')));
  });
});
