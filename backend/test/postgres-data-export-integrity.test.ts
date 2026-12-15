import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Request, RequestHandler, Response } from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Intercambio de datos — integridad y privacidad de las exportaciones.
 *
 * Usa los handlers reales de `/exports`, de los reportes detallados y de los
 * estados financieros con PostgreSQL. Cubre lo que la auditoría de
 * importación/exportación demostró:
 *
 * - Reportes de clientes en XLSX/PDF respetan `sensitive.export` (cédula y
 *   teléfono enmascarados) y la privacidad de archivados, como el CSV.
 * - `/exports` toma importe y moneda del desembolso (el hecho), no el capital
 *   actual del préstamo, y da la moneda de vencidas, promesas e
 *   inconsistencias.
 * - El Libro diario y el Libro mayor exportados son completos, no una página.
 * - Una exportación con muchas filas empatadas en el orden no repite ni
 *   pierde filas.
 * - Otra empresa y otra sucursal no aparecen en ningún archivo.
 */

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Sent = { status: number; headers: Record<string, string>; body: Buffer | string };

function capture(handler: RequestHandler, req: Request): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    let status = 200;
    const res = {
      status(value: number) { status = value; return res; },
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = String(value); return res; },
      attachment(name: string) { headers['content-disposition'] = name; return res; },
      send(body: Buffer | string) { resolve({ status, headers, body }); return res; },
      json(body: unknown) { resolve({ status, headers, body: JSON.stringify(body) }); return res; }
    } as unknown as Response;
    void Promise.resolve(handler(req, res, (error?: unknown) => (error ? reject(error) : resolve({ status, headers, body: '' }))));
  });
}

function sheetXml(buffer: Buffer | string): string {
  const files = unzipSync(new Uint8Array(buffer as Buffer));
  return strFromU8(files['xl/worksheets/sheet1.xml']!);
}

test('PostgreSQL: integridad y privacidad de las exportaciones', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const exportsController = await import('../src/modules/exports/exports.controller.js');
  const reports = await import('../src/modules/reports/reports.service.js');
  const reporting = await import('../src/modules/financial-reporting/financial-reporting.service.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');

  let f!: CashFixture;
  let other!: CashFixture;
  let northBranch = '';
  const marker = `EXP${randomUUID().slice(0, 6)}`;
  const ids: Record<string, string> = {};
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Exportaciones' });
    other = await seedCashTenant(setup, { label: 'Exportaciones otra' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    northBranch = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Norte', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [f.branchId])).rows[0].id;

    async function client(tenant: CashFixture, key: string, branch: string, extra: { document?: string; archived?: boolean } = {}) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant.tenantId]);
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, document_number, phone, status,
           approval_status, created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot,
           origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'Prueba',$5,'8095550177','ACTIVE','APPROVED',$6,$6,CURRENT_TIMESTAMP,$7,'{}'::jsonb,$8,$8)`,
        [id, tenant.tenantId, `CLI-${id.slice(0, 8)}`, `${marker}${key}`, extra.document ?? null, tenant.ownerId,
          tenant.policyVersionId, branch]
      );
      if (extra.archived) {
        await setup.query(
          `UPDATE clients SET status='INACTIVE', approval_status='REJECTED', is_archived=true,
             archived_at=CURRENT_TIMESTAMP, archived_by=$2, archive_reason='Fixture de privacidad' WHERE id=$1`,
          [id, tenant.ownerId]
        );
      }
      return id;
    }

    async function loan(tenant: CashFixture, key: string, clientKey: string, currency: string, principal: string,
      branch: string, dueOffset: number) {
      const id = randomUUID();
      ids[key] = id;
      await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant.tenantId]);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
           created_by, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,$5,$6::numeric,0,1,'MONTHLY',
           (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$8::int,0,$6::numeric,'ACTIVE',$7,$9,'{}'::jsonb,$10,$10)`,
        [id, tenant.tenantId, ids[clientKey], `${marker}-${key}`, currency, principal, tenant.ownerId, dueOffset,
          tenant.policyVersionId, branch]
      );
      await setup.query(
        `INSERT INTO installments (tenant_id, loan_id, installment_number, due_date, principal_amount, interest_amount,
           total_amount, paid_amount, balance_after, status)
         VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$4::int,$3::numeric,0,$3::numeric,0,0,'PENDING')`,
        [tenant.tenantId, id, principal, dueOffset]
      );
      return id;
    }

    await client(f, 'VISIBLE', f.branchId, { document: '40200000119' });
    await client(f, 'ARCHIVED', f.branchId, { document: '40200000127', archived: true });
    await client(f, 'NORTH', northBranch, { document: '40200000135' });
    await client(f, 'USD', f.branchId);
    await client(other, 'FOREIGN', other.branchId, { document: '40200000143' });

    // Préstamo USD vencido, con promesa y con una inconsistencia registrada.
    await loan(f, 'USDLOAN', 'USD', 'USD', '1000.00', f.branchId, -10);
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [f.tenantId]);
    await setup.query(
      `INSERT INTO payment_promises (tenant_id, loan_id, client_id, promised_amount, promised_date, status, recorded_by,
         servicing_branch_id)
       VALUES ($1,$2,$3,250,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+5,'OPEN',$4,$5)`,
      [f.tenantId, ids.USDLOAN, ids.USD, f.ownerId, f.branchId]
    );
    await setup.query(
      `INSERT INTO financial_reconciliation_findings (tenant_id, branch_id, client_id, loan_id, finding_type, severity,
         expected_amount, found_amount, difference_amount, detail, operational_date, fingerprint)
       VALUES ($1,$2,$3,$4,'BALANCE_MISMATCH','WARNING',100,150.5,-50.5,'{}'::jsonb,
         (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date,$5)`,
      [f.tenantId, f.branchId, ids.USD, ids.USDLOAN, `fp-${randomUUID()}`]
    );

    // Desembolso reversado de 1000 y nuevo desembolso de 1200: el capital
    // actual del préstamo es 1200, pero el hecho reversado entregó 1000.
    await loan(f, 'REDISBURSED', 'VISIBLE', 'DOP', '1200.00', f.branchId, 30);
    for (const [status, amount] of [['REVERSED', '1000.00'], ['CONFIRMED', '1200.00']] as const) {
      await setup.query(
        `INSERT INTO loan_disbursements (tenant_id, loan_id, idempotency_key, request_hash, operational_date,
           disbursed_by, status, method, amount, currency, branch_id, reversed_at, reversed_by, reversal_reason)
         VALUES ($1,$2,$3,repeat('a',64),(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-$7::int,$4,$5::text,'TRANSFER',$6::numeric,'DOP',$8,
           CASE WHEN $5::text = 'REVERSED' THEN CURRENT_TIMESTAMP END, CASE WHEN $5::text = 'REVERSED' THEN $4::uuid END,
           CASE WHEN $5::text = 'REVERSED' THEN 'Desembolso equivocado' END)`,
        [f.tenantId, ids.REDISBURSED, randomUUID(), f.ownerId, status, amount, status === 'REVERSED' ? 3 : 1, f.branchId]
      );
    }
  } finally {
    setup.release();
  }

  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      for (const fixture of [f, other]) {
        await purgeTenant(cleanup, fixture.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
      }
    } finally {
      cleanup.release();
      await pool.end();
    }
  });

  const context = { ...f.branchContext, allowedBranchIds: [f.branchId, northBranch] };
  const as = (permissions: string[], params: Record<string, string>, query: Record<string, unknown>,
    options: { userId?: string; branchContext?: typeof context } = {}) => {
    const request = fakeRequest(f, options.userId ?? f.officerId, {
      role: permissions.includes('*') ? 'OWNER' : 'CUSTOM', permissions, params
    }) as any;
    request.query = query;
    request.branchContext = options.branchContext ?? context;
    request.get = () => undefined;
    return request as Request;
  };
  const run = <T>(work: () => Promise<T>, branchContext = context) => withBranch({ ...f, branchContext }, work);
  const csvRows = (body: Buffer | string) => String(body).replace(/^﻿/, '').split('\n');
  const clientPermissions = ['clients.view', 'clients.scope.legacy', 'clients.export', 'clients.sensitive.view'];
  const reportPermissions = ['reports.view', 'reports.export', ...clientPermissions];

  await t.test('1. reporte de clientes XLSX/PDF/CSV enmascara cédula y teléfono sin sensitive.export', async () => {
    for (const format of ['xlsx', 'pdf', 'csv']) {
      const masked = await run(() => capture(reports.exportDetailedReport,
        as(reportPermissions, { reportCode: 'CLIENTS' }, { format, search: marker })));
      const text = format === 'xlsx' ? sheetXml(masked.body) : Buffer.from(masked.body as Buffer).toString('latin1');
      if (format === 'xlsx') {
        assert.ok(text.includes(`${marker}VISIBLE`), 'el cliente sale en el archivo');
        assert.equal(text.includes('40200000119'), false, 'la cédula completa no sale sin sensitive.export');
        assert.equal(text.includes('8095550177'), false, 'el teléfono completo no sale sin sensitive.export');
        assert.ok(text.includes('0119'), 'quedan los últimos dígitos para reconocerla');
      } else if (format === 'csv') {
        assert.equal(masked.headers['content-type'], 'text/csv; charset=utf-8');
        assert.equal(masked.headers['cache-control'], 'private, no-store');
        assert.ok(text.includes(`${marker}VISIBLE`));
        assert.doesNotMatch(text, /40200000119|8095550177/);
      } else {
        assert.equal(masked.headers['content-type'], 'application/pdf');
      }
    }
    const full = await run(() => capture(reports.exportDetailedReport,
      as([...reportPermissions, 'sensitive.export'], { reportCode: 'CLIENTS' }, { format: 'xlsx', search: marker })));
    assert.ok(sheetXml(full.body).includes('40200000119'), 'con sensitive.export sí sale completa');
    const audit = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'
        AND metadata->>'reportCode'='CLIENTS' ORDER BY created_at`, [f.tenantId]))).rows;
    assert.equal(audit.at(-1)?.metadata.sensitiveIncluded, true);
    assert.equal(audit.at(-2)?.metadata.sensitiveIncluded, false);
  });

  await t.test('la proyección de columnas y el acceso se validan antes de entregar un CSV', async () => {
    const csv = (permissions: string[], columns: string) => run(() => capture(reports.exportDetailedReport,
      as(permissions, { reportCode: 'CLIENTS' }, { format: 'csv', search: marker, columns })));
    const allowed = await csv(reportPermissions, 'clientName');
    assert.equal(allowed.status, 200);
    assert.equal(csvRows(allowed.body)[0]?.trim(), '"Cliente"');
    const group = async (partyType: string) => run(() => capture(reports.getDetailedReport,
      as(reportPermissions, { reportCode: 'CLIENTS' }, { search: marker, partyType })));
    const people = JSON.parse(String((await group('PERSON')).body));
    assert.ok(people.rows.length > 0);
    assert.ok(people.rows.every((row: { partyTypeLabel: string }) => row.partyTypeLabel === 'Persona natural'));
    assert.equal(JSON.parse(String((await group('COMPANY')).body)).pagination.total, 0);
    await assert.rejects(csv(reportPermissions, 'unknown'), { status: 400, code: 'REPORT_COLUMNS_INVALID' });
    await assert.rejects(csv(reportPermissions, 'clientName,clientName'), { status: 400, code: 'REPORT_COLUMNS_INVALID' });
    await assert.rejects(csv(['reports.export', ...clientPermissions], 'clientName'), { status: 403 });
    await assert.rejects(csv(['reports.view', 'reports.export'], 'clientName'), { status: 404 });
    await assert.rejects(csv(reportPermissions.filter(permission => permission !== 'clients.export'), 'clientName'), { status: 403 });
  });

  await t.test('2. reportes de clientes ocultan archivados sin el permiso de archivo', async () => {
    for (const code of ['CLIENTS', 'ACTIVE_CLIENTS']) {
      const page = JSON.parse(String((await run(() => capture(reports.getDetailedReport,
        as(reportPermissions, { reportCode: code }, { search: marker, pageSize: '100' })))).body));
      assert.equal(page.rows.some((row: any) => row.clientName.startsWith(`${marker}ARCHIVED`)), false, code);
    }
    const exported = await run(() => capture(reports.exportDetailedReport,
      as(reportPermissions, { reportCode: 'CLIENTS' }, { format: 'xlsx', search: marker })));
    assert.equal(sheetXml(exported.body).includes(`${marker}ARCHIVED`), false);
    const withArchive = JSON.parse(String((await run(() => capture(reports.getDetailedReport,
      as([...reportPermissions, 'clients.archive'], { reportCode: 'CLIENTS' }, { search: marker, pageSize: '100' })))).body));
    assert.ok(withArchive.rows.some((row: any) => row.clientName.startsWith(`${marker}ARCHIVED`)));
  });

  await t.test('3. /exports DISBURSEMENTS usa importe y moneda del hecho', async () => {
    const sent = await run(() => capture(exportsController.getExport,
      as(['loans.view'], { code: 'DISBURSEMENTS' }, {})));
    const lines = csvRows(sent.body).filter((line) => line.includes(`${marker}-REDISBURSED`));
    assert.equal(lines.length, 2);
    const reversed = lines.find((line) => line.includes('"REVERSED"'))!;
    const confirmed = lines.find((line) => line.includes('"CONFIRMED"'))!;
    assert.ok(reversed.includes('"1000.00"'), reversed);
    assert.ok(confirmed.includes('"1200.00"'), confirmed);
  });

  await t.test('4. /exports da la moneda de vencidas, promesas e inconsistencias', async () => {
    for (const [code, permission] of [['OVERDUE_INSTALLMENTS', 'collections.view'],
      ['PAYMENT_PROMISES', 'collections.view'], ['RECONCILIATION_FINDINGS', 'reconciliation.view']] as const) {
      const sent = await run(() => capture(exportsController.getExport, as([permission], { code }, {})));
      const [header, ...rows] = csvRows(sent.body);
      assert.ok(header!.includes('"Moneda"'), `${code} declara la columna Moneda`);
      const line = rows.find((row) => row.includes(`${marker}-USDLOAN`));
      assert.ok(line, `${code} incluye el préstamo`);
      assert.ok(line!.includes('"USD"'), `${code}: ${line}`);
    }
  });

  await t.test('5. /exports escribe una diferencia negativa como cifra', async () => {
    const sent = await run(() => capture(exportsController.getExport,
      as(['reconciliation.view'], { code: 'RECONCILIATION_FINDINGS' }, {})));
    const line = csvRows(sent.body).find((row) => row.includes(`${marker}-USDLOAN`))!;
    assert.ok(line.includes('"-50.50"'), line);
    assert.equal(line.includes(`"'-50.50"`), false, 'la cifra no se convierte en texto');
  });

  await t.test('6. otra empresa y otra sucursal no salen en los archivos', async () => {
    const restricted = { ...context, mode: 'BRANCH' as const, branchId: f.branchId, canViewAll: false,
      allowedBranchIds: [f.branchId] };
    const csv = await run(() => capture(exportsController.getExport,
      as([...clientPermissions, 'sensitive.export'], { code: 'CLIENTS' }, {}, { branchContext: restricted })), restricted);
    const text = String(csv.body);
    assert.ok(text.includes(`${marker}VISIBLE`));
    assert.equal(text.includes(`${marker}NORTH`), false, 'otra sucursal');
    assert.equal(text.includes(`${marker}FOREIGN`), false, 'otra empresa');
    const xlsx = await run(() => capture(reports.exportDetailedReport,
      as([...reportPermissions, 'sensitive.export'], { reportCode: 'CLIENTS' }, { format: 'xlsx', search: marker },
        { branchContext: restricted })), restricted);
    const sheet = sheetXml(xlsx.body);
    assert.ok(sheet.includes(`${marker}VISIBLE`));
    assert.equal(sheet.includes(`${marker}NORTH`), false);
    assert.equal(sheet.includes(`${marker}FOREIGN`), false);
    await assert.rejects(run(() => capture(exportsController.getExport,
      as(['clients.view'], { code: 'CLIENTS' }, { branchId: northBranch }, { branchContext: restricted })), restricted),
    (error: any) => error?.status === 403 || error?.status === 404);
  });

  await t.test('7. muchas filas empatadas en el orden: ni repetidas ni perdidas', async () => {
    const twin = `${marker}TWIN`;
    await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO clients (tenant_id, client_code, first_name, last_name, document_number, phone, status,
         approval_status, created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id)
       SELECT $1, 'TWN-' || n, $2, 'Igual', 'DOC' || lpad(n::text, 8, '0'), '8095550000', 'ACTIVE', 'APPROVED',
              $3, $3, CURRENT_TIMESTAMP, $4, '{}'::jsonb, $5, $5
         FROM generate_series(1, 1250) AS n`,
      [f.tenantId, twin, f.ownerId, f.policyVersionId, f.branchId]));
    const sent = await run(() => capture(reports.exportDetailedReport,
      as(['*'], { reportCode: 'CLIENTS' }, { format: 'xlsx', search: twin }, { userId: f.ownerId })));
    const documents = [...sheetXml(sent.body).matchAll(/DOC(\d{8})/g)].map((match) => match[1]);
    assert.equal(documents.length, 1250, 'una fila por cliente');
    assert.equal(new Set(documents).size, 1250, 'sin repetidas');
  });

  await t.test('8. Libro diario y Libro mayor exportados completos', async () => {
    const owner = (body: unknown, params: Record<string, string> = {}, query: Record<string, unknown> = {}, key?: string) => {
      const request = as(['*'], params, query, { userId: f.ownerId }) as any;
      request.body = body;
      request.get = (name: string) => (name.toLowerCase() === 'idempotency-key' ? key : undefined);
      return request as Request;
    };
    const checker = (params: Record<string, string>) => {
      const request = as(['*'], params, {}, { userId: f.officerId }) as any;
      request.body = {};
      return request as Request;
    };
    const accountId = async (code: string) => (await withTenant(f.tenantId, (c) => c.query(
      'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code]))).rows[0].id as string;
    const expense = await accountId('5300');
    const cash = await accountId('1101');
    const today = (await withTenant(f.tenantId, (c) => c.query(
      `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1`, [f.tenantId]))).rows[0].d;
    // 6 asientos de 199 débitos de 1.00 y un crédito de 199.00: 1200 líneas
    // en el diario y 1194 en el mayor de la cuenta de gasto.
    for (let index = 0; index < 6; index += 1) {
      const lines = [
        ...Array.from({ length: 199 }, () => ({ accountId: expense, debit: '1.00', credit: '0' })),
        { accountId: cash, debit: '0', credit: '199.00' }
      ];
      const draft = await run(() => journal.createManualEntry(owner({
        entryType: 'MANUAL', branchId: f.branchId, accountingDate: today, description: `LIBRO-${marker}-${index}`, lines
      }, {}, {}, randomUUID()))) as any;
      await run(() => journal.postManualEntry(checker({ manualEntryId: draft.id })));
    }
    const journalExport = await run(() => reporting.exportStatement(owner({}, { statement: 'JOURNAL' },
      { from: today, to: today, format: 'xlsx' }))) as any;
    const journalSheet = sheetXml(journalExport.buffer);
    assert.equal((journalSheet.match(new RegExp(`LIBRO-${marker}-`, 'g')) ?? []).length, 1200, 'todas las líneas del diario');
    const ledgerExport = await run(() => reporting.exportStatement(owner({}, { statement: 'GENERAL_LEDGER' },
      { from: today, to: today, accountId: expense, format: 'xlsx' }))) as any;
    const ledgerSheet = sheetXml(ledgerExport.buffer);
    assert.equal((ledgerSheet.match(new RegExp(`LIBRO-${marker}-`, 'g')) ?? []).length, 1194, 'todas las líneas del mayor');
    assert.ok(ledgerSheet.includes('<v>1194</v>'), 'el saldo corrido llega al total de la cuenta');
  });

  await t.test('R2.1 logotipo PDF privado, íntegro y de la empresa seleccionada', async () => {
    const logo = await import('../src/modules/companies/report-logo.service.js');
    const { removeStoredFile } = await import('../src/shared/secure-file-storage.js');
    // JPEG RGB sintético de 8 × 8 píxeles.
    const bytes = Buffer.from([
      '/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQA',
      'AAABAAAACKADAAQAAAABAAAACAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmA',
      'CZjs+EJ+/8AAEQgACAAIAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQE',
      'AAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldY',
      'WVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk',
      '5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMR',
      'BAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdo',
      'aWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz',
      '9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8P',
      'D//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQA',
      'Af/aAAwDAQACEQMRAD8A+a6KKK5z8XP/2Q==',
    ].join(''), 'base64');
    const request = { ...fakeRequest(f, f.ownerId, { body: bytes }), get: () => 'image/jpeg' };
    const created = await capture(logo.uploadReportLogo, request as Request);
    assert.equal(created.status, 201);
    const fileId = JSON.parse(String(created.body)).id;
    const file = (await withTenant(f.tenantId, c => c.query(
      'SELECT storage_key FROM stored_files WHERE tenant_id=$1 AND id=$2', [f.tenantId, fileId]))).rows[0];
    try {
      assert.match(file.storage_key, new RegExp('^'+f.tenantId+'/institution-logos/'));
      assert.equal((await withTenant(other.tenantId, c => logo.loadCustodiedReportLogo(c, other.tenantId))), undefined);
      assert.deepEqual((await withTenant(f.tenantId, c => logo.loadCustodiedReportLogo(c, f.tenantId)))?.bytes, bytes);
      const pdf = await run(() => capture(reports.exportDetailedReport,
        as(['*'], { reportCode: 'CLIENTS' }, { format: 'pdf', search: marker }, { userId: f.ownerId })));
      assert.ok(Buffer.isBuffer(pdf.body) && pdf.body.includes(bytes));
      await assert.rejects(capture(logo.uploadReportLogo, { ...request, body: Buffer.from('invalid jpeg') } as Request), { status: 415 });
    } finally {
      await removeStoredFile(file.storage_key);
      await withTenant(f.tenantId, c => c.query('DELETE FROM stored_files WHERE tenant_id=$1 AND id=$2', [f.tenantId, fileId]));
    }
  });

  await t.test('R2.1 PAR usa todo el capital expuesto y respeta el día de corte estricto', async () => {
    const { readCapitalRisk } = await import('../src/modules/portfolio-aging/portfolio-aging.repository.js');
    await run(() => withTenant(f.tenantId, async c => {
      const date = (await c.query("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text AS date")).rows[0].date;
      await c.query(`UPDATE installments SET due_date=$2::date-61, principal_amount=200, total_amount=200, balance_after=1000
        WHERE loan_id=$1`, [ids.REDISBURSED, date]);
      await c.query(`INSERT INTO installments (tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,
        total_amount,paid_amount,balance_after,status) VALUES ($1,$2,2,$3::date+30,1000,0,1000,0,0,'PENDING')`,
        [f.tenantId, ids.REDISBURSED, date]);
      const input = { tenantId: f.tenantId, userId: f.ownerId, assignedOnly: false, date,
        branchId: f.branchId, productId: '', ownerId: '', byClient: false, readArchivedClients: false, page: 1, limit: 10 };
      const data = await readCapitalRisk(c, input);
      assert.deepEqual(data.rows, [{ currency: 'DOP', exposedCapital: '1200.00', capital30: '1200.00', par30: '100.00',
        capital60: '1200.00', par60: '100.00', capital90: '0', par90: '0.00' }]);
      await c.query("UPDATE installments SET due_date=$2::date-60 WHERE loan_id=$1 AND installment_number=1", [ids.REDISBURSED, date]);
      const exact = await readCapitalRisk(c, input);
      assert.equal(Number(exact.rows[0]?.par60), 0);
      assert.equal(Number(exact.rows[0]?.par30), 100);
      assert.equal((await readCapitalRisk(c, { ...input, branchId: northBranch })).total, 0);
    }));
  });

  await t.test('Reportes reconcilia ambos cortes exactos, incluidos préstamos observados en un solo corte', async () => {
    const { readPortfolioSnapshotComparison } = await import('../src/modules/reports/report-snapshot-source.js');
    await run(() => withTenant(f.tenantId, async c => {
      const date = (await c.query(`SELECT (operational.current_day-3)::text AS "from",
        (operational.current_day-2)::text AS "to",(operational.current_day-1)::text AS "later",
        operational.current_day::text AS today FROM (SELECT
          (now() AT TIME ZONE 'America/Santo_Domingo')::date AS current_day) operational`)).rows[0];
      for (const [cut, capital, overdue] of [[date.from, 500, 8], [date.to, 200, 0], [date.later, 150, 0]]) {
        const saved = await c.query(`INSERT INTO portfolio_aging_snapshot_runs (tenant_id,snapshot_date,timezone)
          VALUES ($1,$2,'America/Santo_Domingo') RETURNING id`, [f.tenantId, cut]);
        const snapshots = [[ids.REDISBURSED, ids.VISIBLE, 'DOP', overdue, capital]];
        if (cut === date.from || cut === date.later) snapshots.push([ids.USDLOAN, ids.USD, 'USD', 10, 700]);
        for (const [loan, customer, currency, days, amount] of snapshots) {
          await c.query(`INSERT INTO portfolio_aging_snapshot_loans (tenant_id,snapshot_run_id,snapshot_date,loan_id,client_id,
            currency,bucket_code,bucket_name,bucket_min_days,days_overdue,principal_balance,overdue_amount,overdue_interest,
            late_fee_amount,total_outstanding,origin_branch_id,servicing_branch_id)
            VALUES ($1,$2,$3,$4,$5,$6,'TEST','Prueba',0,$7,$8,0,0,0,$8,$9,$9)`,
          [f.tenantId, saved.rows[0].id, cut, loan, customer, currency, days, amount, f.branchId]);
        }
      }
      const input = { from: date.from, to: date.to, operationalDate: date.today, status: '', search: '',
        branchId: f.branchId, productId: '', userId: '', clientId: '', currentUserId: f.ownerId, assignedOnly: false };
      assert.equal((await readPortfolioSnapshotComparison(c, f.tenantId, { ...input, to: date.today }, 1, 10, false)).total, 0);
      const result = await readPortfolioSnapshotComparison(c, f.tenantId, input, 1, 10, false);
      assert.equal(Number(result.rows[0]?.openingCapital), 500);
      assert.equal(Number(result.rows[0]?.closingCapital), 200);
      assert.equal(Number(result.rows[0]?.growth), -60);
      const migrations = await readPortfolioSnapshotComparison(c, f.tenantId, input, 1, 10, true);
      assert.equal(migrations.rows[0]?.fromBucket, 'Con atraso');
      assert.equal(migrations.rows[0]?.toBucket, 'Al día');
      assert.equal(migrations.rows[0]?.loans, 1);
      const openingOnly = migrations.rows.find(row => row.currency === 'USD');
      assert.deepEqual(openingOnly, { currency: 'USD', fromBucket: 'Con atraso', toBucket: 'Sin observación',
        loans: 1, openingCapital: '700.00', closingCapital: '0', capitalChange: '-700.00' });
      const later = await readPortfolioSnapshotComparison(c, f.tenantId, { ...input, from: date.to, to: date.later }, 1, 10, true);
      assert.deepEqual(later.rows.find(row => row.currency === 'USD'),
        { currency: 'USD', fromBucket: 'Sin observación', toBucket: 'Con atraso', loans: 1,
          openingCapital: '0', closingCapital: '700.00', capitalChange: '700.00' });
      for (const currency of ['DOP', 'USD']) {
        const comparison = result.rows.find(row => row.currency === currency);
        const movements = migrations.rows.filter(row => row.currency === currency);
        for (const amount of ['openingCapital', 'closingCapital']) {
          assert.equal(movements.reduce((sum, row) => sum + Number(row[amount]), 0), Number(comparison?.[amount]));
        }
      }
      assert.deepEqual((await readPortfolioSnapshotComparison(c, f.tenantId, input, 2, 1, true)).rows, [openingOnly]);
      assert.equal((await readPortfolioSnapshotComparison(c, f.tenantId, input, 3, 1, true)).total, 2);
      assert.equal((await readPortfolioSnapshotComparison(c, f.tenantId, { ...input, branchId: northBranch }, 1, 10, false)).total, 0);
      assert.equal((await readPortfolioSnapshotComparison(c, f.tenantId, { ...input, branchId: northBranch }, 1, 10, true)).total, 0);
      assert.equal((await readPortfolioSnapshotComparison(c, f.tenantId, { ...input, assignedOnly: true }, 1, 10, true)).total, 0);
    }));
    const { rows: [dates] } = await withTenant(f.tenantId, c => c.query(`SELECT min(snapshot_date)::text AS "from",
      (min(snapshot_date)+1)::text AS "to" FROM portfolio_aging_snapshot_runs WHERE tenant_id=$1`, [f.tenantId]));
    const params = { reportCode: 'PORTFOLIO_ARREARS_MIGRATION' };
    const filters = { ...dates, branchId: f.branchId };
    const permissions = ['reports.view', 'reports.export', 'loans.view'];
    const detail = await run(() => capture(reports.getDetailedReport, as(permissions, params, filters)));
    assert.ok(JSON.parse(String(detail.body)).rows.some((row: Record<string, unknown>) =>
      row.currency === 'USD' && row.toBucket === 'Sin observación' && Number(row.openingCapital) === 700));
    for (const format of ['csv','xlsx','pdf']) {
      const response = await run(() => capture(reports.exportDetailedReport, as(permissions, params, { ...filters, format })));
      if (format === 'csv') assert.ok(csvRows(response.body).some(line => line.includes('USD') && line.includes('Sin observación')));
      if (format === 'xlsx') assert.match(sheetXml(response.body), /Sin observación/);
      if (format === 'pdf') assert.match(String(response.body), /^%PDF/);
    }
  });

  await t.test('5.001 filas: el límite síncrono queda intacto y la cola entrega los tres archivos privados completos', async () => {
    const bulk = `${marker}BULK`;
    await withTenant(f.tenantId, c => makeBusinessOfficer(c, {
      tenantId: f.tenantId, userId: f.officerId, assignedBy: f.ownerId
    }));
    await withTenant(f.tenantId, (c) => c.query(
      `INSERT INTO clients (tenant_id, client_code, first_name, last_name, phone, status,
         approval_status, created_by, reviewed_by, reviewed_at, policy_version_id, policy_snapshot,
         origin_branch_id, servicing_branch_id, assigned_to)
       SELECT $1, 'BULK-' || n, $2, 'Sintético', '8095550000', 'ACTIVE', 'APPROVED',
              $3, $3, CURRENT_TIMESTAMP, $4, '{}'::jsonb, $5, $5, $6
         FROM generate_series(1, 5001) AS n`,
      [f.tenantId, bulk, f.ownerId, f.policyVersionId, f.branchId, f.officerId]));
    try {
      const auditCount = async () => (await withTenant(f.tenantId, (c) => c.query(
        `SELECT count(*) AS n FROM audit_logs WHERE tenant_id=$1 AND action='REPORT_EXPORTED'`, [f.tenantId]))).rows[0].n;
      const before = await auditCount();
      await assert.rejects(run(() => capture(reports.exportDetailedReport,
        as(reportPermissions, { reportCode: 'CLIENTS' }, { format: 'csv', search: bulk }))), { status: 413 });
      assert.equal(await auditCount(), before);

      const { enqueueReportExport, maintainReportExports, reportExportJob } = await import('../src/modules/reports/report-jobs.service.js');
      const { processNextJob } = await import('../src/modules/operations/job-worker.service.js');
      const { branchContextFor } = await import('../src/modules/branches/branch-access.service.js');
      const { jobs } = await import('../src/modules/operations/operations.repository.js');
      const sessionId = randomUUID();
      const membership = (await withTenant(f.tenantId, (c) => c.query(
        `SELECT id, membership_effective_permissions_058(tenant_id,id) AS permissions
         FROM memberships WHERE tenant_id=$1 AND user_id=$2`, [f.tenantId, f.ownerId]))).rows[0];
      await withTenant(f.tenantId, (c) => c.query(
        `INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,
          public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce)
         VALUES ($1,$2,$3,$4,1,now()+interval '1 hour',repeat('c',43),'{}'::jsonb,gen_random_uuid(),
           repeat('b',64),now()+interval '1 day','nonce')`, [sessionId,f.tenantId,membership.id,f.ownerId]));
      const auth = { tenantId: f.tenantId, userId: f.ownerId, role: 'OWNER', roleCode: 'OWNER', isTenantOwner: true,
        permissions: membership.permissions, sessionId, membershipId: membership.id, authVersion: 1 } as import('../src/shared/types.js').SessionUser;
      const branch = await branchContextFor(auth, 'ALL');
      const enqueue = async (format: string, key = randomUUID(), search = bulk, signed = auth, selected = branch) => {
        const request = { auth: signed, branchContext: selected, params: { reportCode: 'CLIENTS' }, body: { format, search }, get: () => key };
        return capture(enqueueReportExport, request as unknown as Request);
      };
      const read = (id: string, path = '', method = 'GET', readAuth = auth) => capture(reportExportJob,
        { auth: readAuth, params: { jobId: id }, path, method } as unknown as Request);
      const body = (response: Sent) => JSON.parse(String(response.body));
      const started = performance.now();
      for (const format of ['csv','pdf','xlsx']) {
        const key = randomUUID();
        const accepted = await enqueue(format, key);
        assert.equal(accepted.status, 202);
        const task = body(accepted);
        assert.equal(body(await enqueue(format, key)).id, task.id);
        await assert.rejects(enqueue(format, key, 'otra búsqueda'), { status: 409 });
        await assert.rejects(read(task.id,'/file'), { status: 404 });
        assert.equal(await processNextJob(f.tenantId), true);
        assert.equal(body(await read(task.id)).status, 'SUCCEEDED');
        const downloaded = await read(task.id, '/file');
        assert.equal(downloaded.headers['cache-control'], 'private, no-store');
        if (format === 'csv') assert.equal(csvRows(downloaded.body).length, 5003);
        if (format === 'pdf') assert.match(String(downloaded.body), /%PDF-1/);
        if (format === 'xlsx') assert.equal((sheetXml(downloaded.body).match(new RegExp(bulk + ' Sintético</t>', 'g')) ?? []).length, 5001);
        await assert.rejects(read(task.id, '/file', 'GET', { ...auth, userId: f.officerId }), { status: 404 });
        await assert.rejects(read(task.id, '/file', 'GET', { ...auth, tenantId: other.tenantId }), { status: 404 });
        await withTenant(f.tenantId, async c => {
          await c.query("UPDATE background_jobs SET created_at=now()-interval '1 day' WHERE id=$1", [task.id]);
          await maintainReportExports(c, f.tenantId);
          assert.equal((await c.query('SELECT id FROM background_jobs WHERE id=$1', [task.id])).rowCount, 0);
        });
        await assert.rejects(read(task.id, '/file'), { status: 404 });
      }
      t.diagnostic(`Tres exportaciones de 5.001 filas completadas en ${Math.round(performance.now()-started)} ms.`);
      const officerSessionId = randomUUID();
      const officer = await withTenant(f.tenantId, async c => {
        const { rows: [member] } = await c.query('SELECT id,role_id FROM memberships WHERE tenant_id=$1 AND user_id=$2',
          [f.tenantId, f.officerId]);
        await c.query(`UPDATE roles SET permissions=permissions||ARRAY['reports.view','reports.export','clients.view','clients.export','clients.scope.portfolio','portfolio.assigned']
          WHERE id=$1`, [member.role_id]);
        const { rows: [effective] } = await c.query(`SELECT membership_effective_permissions_058($1,$2) AS permissions,
          auth_version FROM users WHERE id=$3`, [f.tenantId, member.id, f.officerId]);
        await c.query(`INSERT INTO auth_sessions (id,tenant_id,membership_id,user_id,auth_version,expires_at,key_thumbprint,
          public_jwk,refresh_family_id,current_refresh_token_hash,refresh_expires_at,dpop_nonce)
          VALUES ($1,$2,$3,$4,$5,now()+interval '1 hour',repeat('d',43),'{}'::jsonb,gen_random_uuid(),
          repeat('e',64),now()+interval '1 day','nonce')`, [officerSessionId, f.tenantId, member.id, f.officerId, effective.auth_version]);
        return { ...auth, role: 'CUSTOM' as const, roleCode: 'CASH_OFFICER', isTenantOwner: false, userId: f.officerId, membershipId: member.id,
          sessionId: officerSessionId, authVersion: effective.auth_version, permissions: effective.permissions };
      });
      const restrictedBranch = await branchContextFor(officer, f.branchId);
      assert.equal(restrictedBranch.canViewAll, false);
      assert.ok(officer.permissions.includes('portfolio.assigned'));
      const restricted = body(await enqueue('csv', randomUUID(), bulk, officer, restrictedBranch));
      assert.equal(await processNextJob(f.tenantId), true);
      assert.equal(body(await read(restricted.id, '', 'GET', officer)).status, 'SUCCEEDED');
      assert.equal(csvRows((await read(restricted.id, '/file', 'GET', officer)).body).length, 5003);
      await withTenant(f.tenantId, c => c.query(`UPDATE clients SET assigned_to=NULL WHERE id=(
        SELECT id FROM clients WHERE tenant_id=$1 AND first_name=$2 ORDER BY client_code LIMIT 1)`, [f.tenantId, bulk]));
      await assert.rejects(read(restricted.id, '/file', 'GET', officer), { status: 409 });
      assert.deepEqual((await withTenant(f.tenantId, c =>
        c.query('SELECT status,result FROM background_jobs WHERE id=$1', [restricted.id]))).rows[0],
        { status: 'FAILED', result: null });

      const canceled = body(await enqueue('csv'));
      assert.equal(body(await read(canceled.id, '', 'DELETE')).status, 'CANCELED');
      const generated = body(await enqueue('csv'));
      assert.equal(await processNextJob(f.tenantId), true);
      const revoked = body(await enqueue('csv'));
      const generic = await withTenant(f.tenantId, c => jobs(c, { tenantId: f.tenantId, status: '', jobType: '', page: 1, limit: 100 }));
      assert.equal(generic.items.some(job => job.id === generated.id || job.id === revoked.id), false);
      const { revokeAuthSession } = await import('../src/modules/auth/auth-session.service.js');
      // Keep the worker inside the data read while another connection revokes
      // the session. The claim and initial authorization precede this read.
      const locker = await pool.connect();
      let working: Promise<boolean> | undefined;
      try {
        await locker.query('BEGIN');
        await locker.query('LOCK TABLE clients IN ACCESS EXCLUSIVE MODE');
        working = processNextJob(f.tenantId);
        const deadline = Date.now() + 2_000;
        let waiting = false;
        while (Date.now() < deadline && !waiting) {
          const { rows: [row] } = await locker.query(`SELECT EXISTS (
            SELECT 1 FROM pg_locks WHERE locktype='relation' AND relation='clients'::regclass AND NOT granted
          ) AS waiting`);
          waiting = row.waiting;
          if (!waiting) await delay(10);
        }
        assert.equal(waiting, true, 'el worker comenzó la lectura antes de revocar');
        assert.equal(await revokeAuthSession(f.tenantId, sessionId, 'TEST_REPORT_ACCESS_REVOKED'), true);
      } finally {
        await locker.query('ROLLBACK');
        locker.release();
        assert.equal(await working, true);
      }
      await assert.rejects(read(generated.id, '/file'), { status: 403 });
      const blocked = await withTenant(f.tenantId, c => c.query('SELECT status,result FROM background_jobs WHERE id=$1', [revoked.id]));
      assert.deepEqual(blocked.rows[0], { status: 'FAILED', result: null });
      const { processNotificationOutbox } = await import('../src/modules/notifications/notification-worker.service.js');
      await processNotificationOutbox();
      await processNotificationOutbox();
      const notices = await withTenant(f.tenantId, c => c.query(`SELECT n.recipient_user_id,n.title,n.action_url,n.metadata
        FROM notifications n WHERE n.tenant_id=$1 AND n.resource_type='report_export'`, [f.tenantId]));
      assert.equal(notices.rows.filter(n => n.recipient_user_id === f.officerId).length, 2, 'un aviso por resultado');
      assert.equal(notices.rows.filter(n => n.recipient_user_id === f.cashierId).length, 0);
      assert.ok(notices.rows.every(n => n.action_url === '/reportes' && !Object.keys(n.metadata).length));

    } finally {
      // Acota también la limpieza de las relaciones de miles de clientes sintéticos.
      let deleted = 0;
      while (deleted < 5001) {
        const removed = await withTenant(f.tenantId, (c) => c.query(
          `DELETE FROM clients WHERE id IN (
             SELECT id FROM clients WHERE tenant_id=$1 AND first_name=$2 LIMIT 250
           )`, [f.tenantId, bulk]));
        if (!removed.rowCount) break;
        deleted += removed.rowCount;
      }
    }
  });
});
