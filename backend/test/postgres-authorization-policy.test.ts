import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { runWithClientActor } from '../src/core/security/client-access.js';
import type { AuthenticatedRequest } from '../src/shared/types.js';

/*
 * Políticas de autorización aprobadas (auditoría 12.1), con PostgreSQL real y
 * los handlers reales.
 *
 * - Reportes con clientes identificables exigen `reports.view` y
 *   `clients.view`: el directorio de clientes, el ranking de morosos del
 *   resumen, la lista de clientes de los filtros y el filtro por cliente.
 *   `sensitive.export` sigue decidiendo los datos completos y la regla de
 *   archivados y la cartera asignada siguen aplicando.
 * - La exportación de la nómina de un período deja evidencia de su entrega
 *   autorizada, sin importes ni nombres, y falla cerrada si no puede.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Sent = { status: number; headers: Record<string, string>; body: any; nextCalled: boolean };

function capture(handler: RequestHandler, req: Request): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    let status = 200;
    const res = {
      status(value: number) { status = value; return res; },
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = String(value); return res; },
      send(body: unknown) { resolve({ status, headers, body, nextCalled: false }); return res; },
      json(body: unknown) { resolve({ status, headers, body, nextCalled: false }); return res; }
    } as unknown as Response;
    void runWithClientActor((req as AuthenticatedRequest).auth, () => handler(req, res, (error?: any) => {
      if (!error) return resolve({ status, headers, body: undefined, nextCalled: true });
      if (typeof error?.status === 'number') return resolve({ status: error.status, headers, body: error, nextCalled: false });
      reject(error);
    }));
  });
}

const sheetOf = (buffer: Buffer) => strFromU8(unzipSync(new Uint8Array(buffer))['xl/worksheets/sheet1.xml']!);

test('PostgreSQL: políticas de autorización — reportes de clientes y nómina', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const reports = await import('../src/modules/reports/reports.service.js');
  const payroll = await import('../src/modules/payroll/payroll.service.js');
  const exportsController = await import('../src/modules/exports/exports.controller.js');
  const { allowPermission } = await import('../src/core/security/auth.middleware.js');

  let f!: CashFixture;
  let other!: CashFixture;
  const marker = `AP${randomUUID().slice(0, 6)}`;
  const ids: Record<string, string> = {};
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Políticas' });
    other = await seedCashTenant(setup, { label: 'Políticas otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    for (const officerUserId of [f.officerId, f.cashierId]) {
      await insertAssignment(setup, { tenantId: f.tenantId, officerUserId, reason: 'Fixture de cartera',
        effectiveFrom: null, effectiveUntil: null, assignedBy: f.ownerId });
    }
    async function client(key: string, assignedTo: string | null, extra: { document: string; archived?: boolean }) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, document_number, phone, status,
           approval_status, created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'Prueba',$5,'8095550188','ACTIVE','APPROVED',$6,$6,CURRENT_TIMESTAMP,$7,$8,'{}'::jsonb,$9,$9)`,
        [id, f.tenantId, `CLI-${id.slice(0, 8)}`, `${marker}${key}`, extra.document, f.ownerId, assignedTo,
          f.policyVersionId, f.branchId]);
      if (extra.archived) {
        await setup.query(
          `UPDATE clients SET status='INACTIVE', approval_status='REJECTED', is_archived=true,
             archived_at=CURRENT_TIMESTAMP, archived_by=$2, archive_reason='Fixture de privacidad' WHERE id=$1`,
          [id, f.ownerId]);
      }
    }
    await client('MINE', f.officerId, { document: '40200000150' });
    await client('THEIRS', f.cashierId, { document: '40200000168' });
    await client('ARCHIVED', null, { document: '40200000176', archived: true });
    // Préstamo vencido del cliente propio: aparece entre los morosos.
    const loanId = randomUUID();
    ids.loan = loanId;
    await setup.query(
      `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
         installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
         created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
       VALUES ($1,$2,$3,$4,'DOP',500,0,1,'MONTHLY',(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-20,
         0,500,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
      [loanId, f.tenantId, ids.MINE, `${marker}-LOAN`, f.ownerId, f.officerId, f.policyVersionId, f.branchId]);
    await setup.query(
      `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
         total_amount, paid_amount, balance_after, status)
       VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-20,500,0,500,0,0,'PENDING')`,
      [f.tenantId, loanId]);

    // Nómina de un período con un renglón.
    const employee = (await setup.query(
      `INSERT INTO employees (tenant_id, employee_code, first_name, last_name, position, hired_on, base_salary,
         currency, created_by)
       VALUES ($1,$2,'Ana','Nómina','Cajera','2026-01-01',41234.56,'DOP',$3) RETURNING id`,
      [f.tenantId, `EMP-${marker}`, f.ownerId])).rows[0].id;
    ids.period = (await setup.query(
      `INSERT INTO payroll_periods (tenant_id, code, name, starts_on, ends_on, pay_date, pay_frequency, currency,
         created_by)
       VALUES ($1,$2,'Septiembre','2026-09-01','2026-09-30','2026-09-30','MONTHLY','DOP',$3) RETURNING id`,
      [f.tenantId, `NOM-${marker}`, f.ownerId])).rows[0].id;
    await setup.query(
      `INSERT INTO payroll_items (tenant_id, period_id, employee_id, employee_snapshot, base_salary_snapshot,
         currency, gross_amount, deductions_amount, net_amount)
       VALUES ($1,$2,$3,$4::jsonb,41234.56,'DOP',41234.56,1183.43,40051.13)`,
      [f.tenantId, ids.period, employee, JSON.stringify({ fullName: 'Ana Nómina', position: 'Cajera',
        employeeCode: `EMP-${marker}` })]);
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await cleanup.query('DROP TRIGGER IF EXISTS fail_payroll_export_audit ON audit_logs').catch(() => undefined);
      await cleanup.query('DROP FUNCTION IF EXISTS fail_payroll_export_audit()').catch(() => undefined);
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const as = (permissions: string[], options: {
    params?: Record<string, string>; query?: Record<string, unknown>; userId?: string; tenant?: CashFixture;
  } = {}) => {
    const fixture = options.tenant ?? f;
    return {
      auth: {
        tenantId: fixture.tenantId, userId: options.userId ?? fixture.officerId,
        role: permissions.includes('*') ? 'OWNER' : 'CUSTOM', roleCode: permissions.includes('*') ? 'OWNER' : 'CUSTOM',
        permissions, clientType: 'web'
      },
      branchContext: fixture.branchContext,
      params: options.params ?? {}, query: options.query ?? {}, body: {}, get: () => undefined
    } as unknown as Request;
  };
  const run = <T>(work: () => Promise<T>, fixture = f) => withBranch(fixture, work);
  const userA = ['reports.view', 'reports.export'];
  const clientAccess = ['clients.view', 'clients.scope.legacy'];
  const userB = [...userA, ...clientAccess, 'clients.export'];
  const userC = [...userB, 'clients.sensitive.view', 'sensitive.export'];
  const CLIENT_REPORTS = ['CLIENTS', 'ACTIVE_CLIENTS', 'DELINQUENT_CLIENTS'];
  const names = (rows: Array<{ name?: string; clientName?: string }>) => rows.map((row) => row.name ?? row.clientName ?? '');

  await t.test('A1. reports.view sin clients.view: sin reportes de clientes en catálogo, pantalla ni archivo', async () => {
    const catalog = await run(() => capture(reports.getReportCatalog, as(userA)));
    const codes = (catalog.body.reports as Array<{ code: string }>).map((report) => report.code);
    for (const code of CLIENT_REPORTS) assert.equal(codes.includes(code), false, `${code} en el catálogo`);
    assert.ok(codes.includes('LOANS'), 'los reportes de cartera siguen disponibles');
    for (const code of CLIENT_REPORTS) {
      const screen = await run(() => capture(reports.getDetailedReport, as(userA, { params: { reportCode: code } })));
      assert.equal(screen.status, 404, `${code} en pantalla`);
      const file = await run(() => capture(reports.exportDetailedReport,
        as(userA, { params: { reportCode: code }, query: { format: 'xlsx' } })));
      assert.equal(file.status, 404, `${code} exportado`);
    }
  });

  await t.test('A2. reports.view sin clients.view: resumen y filtros sin nombres de clientes', async () => {
    const summary = await run(() => capture(reports.getReports, as(userA)));
    assert.equal(summary.status, 200);
    assert.deepEqual(summary.body.delinquentClients, [], 'ranking de morosos');
    assert.deepEqual(summary.body.options.clients, [], 'lista de clientes del filtro');
    assert.ok(Array.isArray(summary.body.portfolio), 'el resumen agregado sigue disponible');
    const loans = await run(() => capture(reports.getDetailedReport, as(userA, { params: { reportCode: 'LOANS' } })));
    assert.equal(loans.status, 200);
    assert.deepEqual(loans.body.options.clients, []);
    for (const handler of [reports.getReports, reports.getDetailedReport]) {
      const filtered = await run(() => capture(handler,
        as(userA, { params: { reportCode: 'LOANS' }, query: { clientId: ids.MINE } })));
      assert.equal(filtered.status, 403, 'filtrar por un cliente identifica al cliente');
    }
  });

  await t.test('B. acceso autorizado al directorio y exportación enmascarada sin archivados', async () => {
    const screen = await run(() => capture(reports.getDetailedReport,
      as(userB, { params: { reportCode: 'CLIENTS' }, query: { search: marker, pageSize: '100' } })));
    assert.equal(screen.status, 200);
    assert.ok(names(screen.body.rows).some((name) => name.startsWith(`${marker}MINE`)));
    assert.equal(names(screen.body.rows).some((name) => name.startsWith(`${marker}ARCHIVED`)), false);
    const file = await run(() => capture(reports.exportDetailedReport,
      as(userB, { params: { reportCode: 'CLIENTS' }, query: { format: 'xlsx', search: marker } })));
    const sheet = sheetOf(file.body);
    assert.ok(sheet.includes(`${marker}MINE`));
    assert.equal(sheet.includes('40200000150'), false, 'sin sensitive.export la cédula va enmascarada');
    const summary = await run(() => capture(reports.getReports, as(userB)));
    assert.ok(names(summary.body.delinquentClients).some((name) => name.startsWith(`${marker}MINE`)));
    const optionNames = names(summary.body.options.clients);
    assert.ok(optionNames.some((name) => name.startsWith(`${marker}MINE`)));
    assert.equal(optionNames.some((name) => name.startsWith(`${marker}ARCHIVED`)), false, 'archivado en el filtro');
    const detailed = await run(() => capture(reports.getDetailedReport, as(userB, { params: { reportCode: 'LOANS' } })));
    assert.equal(names(detailed.body.options.clients).some((name) => name.startsWith(`${marker}ARCHIVED`)), false);
    const withArchive = await run(() => capture(reports.getReports, as([...userB, 'clients.archive'])));
    assert.ok(names(withArchive.body.options.clients).some((name) => name.startsWith(`${marker}ARCHIVED`)));
  });

  await t.test('C. con sensitive.export: datos completos dentro del alcance', async () => {
    const file = await run(() => capture(reports.exportDetailedReport,
      as(userC, { params: { reportCode: 'CLIENTS' }, query: { format: 'xlsx', search: marker } })));
    const sheet = sheetOf(file.body);
    assert.ok(sheet.includes('40200000150'));
    assert.equal(sheet.includes(`${marker}ARCHIVED`), false);
    const events = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'
          AND metadata->>'reportCode'='CLIENTS' AND (metadata->>'sensitiveIncluded')::boolean`, [f.tenantId]))).rows[0].n;
    assert.equal(events, 1, 'una exportación sensible, un evento');
    const csv = await run(() => capture(exportsController.getExport,
      as([...clientAccess, 'clients.export', 'clients.sensitive.view', 'sensitive.export'], { params: { code: 'CLIENTS' } })));
    assert.ok(String(csv.body).includes('40200000150'));
    const data = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='DATA_EXPORTED' AND metadata->>'code'='CLIENTS'`,
      [f.tenantId]))).rows;
    assert.equal(data.length, 1, 'el catálogo CSV ya audita: un evento, sin duplicar');
    assert.equal(data[0].metadata.sensitiveIncluded, true);
    assert.equal(JSON.stringify(data[0].metadata).includes('40200000150'), false, 'sin datos personales en la bitácora');
  });

  await t.test('D/E. sin reports.view o sin permisos: denegado en la ruta', async () => {
    for (const permissions of [['clients.view'], []]) {
      const outcome = await capture(allowPermission('reports.view'), as(permissions));
      assert.equal(outcome.status, 403);
      assert.equal(outcome.nextCalled, false);
    }
  });

  await t.test('Cartera asignada: el filtro de clientes y el directorio respetan la cartera', async () => {
    const assigned = [...userB.filter(permission => permission !== 'clients.scope.legacy'),
      'clients.scope.portfolio', 'portfolio.assigned'];
    const summary = await run(() => capture(reports.getReports, as(assigned)));
    const optionNames = names(summary.body.options.clients);
    assert.ok(optionNames.some((name) => name.startsWith(`${marker}MINE`)));
    assert.equal(optionNames.some((name) => name.startsWith(`${marker}THEIRS`)), false, 'cliente de otra cartera en el filtro');
    const screen = await run(() => capture(reports.getDetailedReport,
      as(assigned, { params: { reportCode: 'CLIENTS' }, query: { search: marker, pageSize: '100' } })));
    assert.equal(names(screen.body.rows).some((name) => name.startsWith(`${marker}THEIRS`)), false);
  });

  const payrollAudits = async () => (await withTenant(f.tenantId, (c) => c.query(
    `SELECT metadata, entity_type AS "entityType", entity_id AS "entityId", user_id AS "userId"
       FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED' AND entity_type='payroll_period'
      ORDER BY created_at`, [f.tenantId]))).rows;

  await t.test('B1. nómina por período: entrega autorizada auditada, sin importes ni nombres', async () => {
    const outcome = await run(() => capture(payroll.getPayrollPeriodExport,
      as(['payroll.view', 'employees.view'], { params: { id: ids.period }, userId: f.ownerId })));
    assert.equal(outcome.status, 200);
    assert.ok(Buffer.isBuffer(outcome.body));
    const events = await payrollAudits();
    assert.equal(events.length, 1, 'un evento por entrega');
    assert.equal(events[0].entityId, ids.period);
    assert.equal(events[0].userId, f.ownerId);
    assert.equal(events[0].metadata.format, 'XLSX');
    assert.equal(events[0].metadata.reportCode, 'PAYROLL_BY_PERIOD');
    const stored = JSON.stringify(events[0].metadata);
    for (const forbidden of ['41234', '40051', 'Ana', 'Nómina']) {
      assert.equal(stored.includes(forbidden), false, `la bitácora no guarda ${forbidden}`);
    }
  });

  await t.test('B2. nómina: sin permiso, otra empresa o fallo de la bitácora no entregan archivo', async () => {
    const before = (await payrollAudits()).length;
    const denied = await capture(allowPermission('payroll.view'), as(['employees.view', 'employees.salary.view']));
    assert.equal(denied.status, 403);
    const foreign = await run(() => capture(payroll.getPayrollPeriodExport,
      as(['payroll.view'], { params: { id: ids.period }, tenant: other, userId: other.ownerId })), other);
    assert.equal(foreign.status, 404, 'el período de otra empresa no existe para ella');
    assert.equal((await payrollAudits()).length, before, 'ni la denegación ni el 404 se auditan como entrega');
    await pool.query(`CREATE FUNCTION fail_payroll_export_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action = 'REPORT_EXPORTED' AND NEW.entity_type = 'payroll_period' THEN
          RAISE EXCEPTION 'bitácora no disponible (prueba)';
        END IF;
        RETURN NEW;
      END $$`);
    await pool.query(`CREATE TRIGGER fail_payroll_export_audit BEFORE INSERT ON audit_logs
      FOR EACH ROW EXECUTE FUNCTION fail_payroll_export_audit()`);
    try {
      await assert.rejects(run(() => capture(payroll.getPayrollPeriodExport,
        as(['payroll.view'], { params: { id: ids.period }, userId: f.ownerId }))),
      'sin evidencia no se entrega la nómina');
    } finally {
      await pool.query('DROP TRIGGER fail_payroll_export_audit ON audit_logs');
      await pool.query('DROP FUNCTION fail_payroll_export_audit()');
    }
    assert.equal((await payrollAudits()).length, before);
    const retry = await run(() => capture(payroll.getPayrollPeriodExport,
      as(['payroll.view'], { params: { id: ids.period }, userId: f.ownerId })));
    assert.equal(retry.status, 200);
    assert.equal((await payrollAudits()).length, before + 1, 'el reintento es otra entrega y deja su evento');
  });

  await t.test('RRHH: el salario no sale con permisos genéricos', async () => {
    const reportsOnly = await run(() => capture(reports.getDetailedReport,
      as(['reports.view', 'employees.view'], { params: { reportCode: 'EMPLOYEE_SALARIES' } })));
    assert.equal(reportsOnly.status, 404, 'salarios vigentes exige employees.salary.view');
    const payrollReport = await run(() => capture(reports.getDetailedReport,
      as(['reports.view', 'employees.view'], { params: { reportCode: 'PAYROLL_BY_PERIOD' } })));
    assert.equal(payrollReport.status, 404, 'nómina por período exige payroll.view');
  });

  await t.test('Filtro de estado: valores del servidor, aplicado, validado y descrito en el archivo', async () => {
    const viewer = ['reports.view', 'loans.view', 'reports.export', ...clientAccess];
    const loans = await run(() => capture(reports.getDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { search: marker } })));
    assert.equal(loans.status, 200);
    assert.equal(loans.body.report.supportsStatus, true);
    assert.equal(loans.body.report.statusFilter.label, 'Estado');
    assert.ok(loans.body.report.statusFilter.values.includes('ACTIVE'));
    assert.deepEqual(loans.body.options.statuses, loans.body.report.statusFilter.values);

    const active = await run(() => capture(reports.getDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { search: marker, status: 'ACTIVE' } })));
    assert.ok(active.body.rows.some((row: { loanNumber: string }) => row.loanNumber === `${marker}-LOAN`));
    assert.equal(active.body.filters.status, 'ACTIVE');
    const paid = await run(() => capture(reports.getDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { search: marker, status: 'PAID' } })));
    assert.equal(paid.body.rows.length, 0, 'el estado se aplica a las filas');

    const invalid = await run(() => capture(reports.getDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { status: 'VOIDED' } })));
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'REPORT_STATUS_INVALID');
    const invalidFile = await run(() => capture(reports.exportDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { format: 'xlsx', status: 'VOIDED' } })));
    assert.equal(invalidFile.status, 400, 'tampoco se exporta con un estado inválido');

    const file = await run(() => capture(reports.exportDetailedReport,
      as(viewer, { params: { reportCode: 'LOANS' }, query: { format: 'xlsx', search: marker, status: 'ACTIVE' } })));
    assert.equal(file.status, 200);
    const sheet = sheetOf(file.body);
    assert.ok(sheet.includes(`${marker}-LOAN`));
    assert.ok(sheet.includes('Estado: Activo'), 'el archivo dice qué estado se filtró, en palabras');

    // «Clientes activos» ya filtra por ACTIVE: no ofrece un estado que no cambia nada
    // y uno enviado se ignora, como el resto de filtros que el reporte no declara.
    const activeClients = await run(() => capture(reports.getDetailedReport,
      as(['reports.view', ...clientAccess], { params: { reportCode: 'ACTIVE_CLIENTS' }, query: { status: 'INACTIVE' } })));
    assert.equal(activeClients.status, 200);
    assert.equal(activeClients.body.report.supportsStatus, false);
    assert.equal(activeClients.body.report.statusFilter, undefined);
    assert.deepEqual(activeClients.body.options.statuses, []);
    assert.equal(activeClients.body.filters.status, null);
  });
});
