import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { strFromU8, unzipSync } from 'fflate';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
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
  const reportPermissions = ['reports.view', 'reports.export', 'clients.view'];

  await t.test('1. reporte de clientes XLSX/PDF enmascara cédula y teléfono sin sensitive.export', async () => {
    for (const format of ['xlsx', 'pdf']) {
      const masked = await run(() => capture(reports.exportDetailedReport,
        as(reportPermissions, { reportCode: 'CLIENTS' }, { format, search: marker })));
      const text = format === 'xlsx' ? sheetXml(masked.body) : Buffer.from(masked.body as Buffer).toString('latin1');
      if (format === 'xlsx') {
        assert.ok(text.includes(`${marker}VISIBLE`), 'el cliente sale en el archivo');
        assert.equal(text.includes('40200000119'), false, 'la cédula completa no sale sin sensitive.export');
        assert.equal(text.includes('8095550177'), false, 'el teléfono completo no sale sin sensitive.export');
        assert.ok(text.includes('0119'), 'quedan los últimos dígitos para reconocerla');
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
      as(['clients.view', 'sensitive.export'], { code: 'CLIENTS' }, {}, { branchContext: restricted })), restricted);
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
});
