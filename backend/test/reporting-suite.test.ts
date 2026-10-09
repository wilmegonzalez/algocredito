import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { strFromU8, unzipSync } from 'fflate';
import { REPORT_CATALOG, REPORT_CODES } from '../src/modules/reports/report-catalog.js';
import {
  createDetailedReportPdf,
  createDetailedReportXlsx
} from '../src/modules/reports/report-export.service.js';
import {
  detailedReportData,
  detailedReportOptions
} from '../src/modules/reports/reports.repository.js';
import { reportIsAvailable } from '../src/modules/reports/reports.service.js';
import {
  detailedReportExportQuerySchema,
  detailedReportQuerySchema
} from '../src/modules/reports/reports.schemas.js';

const filters = {
  from: '2026-08-01',
  to: '2026-08-22',
  productId: '',
  status: '',
  userId: '',
  clientId: '',
  branchId: '',
  search: '',
  operationalDate: '2026-08-22',
  assignedOnly: false,
  currentUserId: '22222222-2222-4222-8222-222222222222'
};

test('professional catalog exposes every requested report with PDF and XLSX', () => {
  // 25 de cartera y operación más los 8 de personal y nómina.
  assert.equal(REPORT_CATALOG.length, 33);
  assert.deepEqual(REPORT_CATALOG.map((item) => item.code), REPORT_CODES);
  assert.deepEqual(
    new Set(REPORT_CATALOG.map((item) => item.category)),
    new Set([
      'LOANS', 'COLLECTIONS', 'PAYMENTS', 'CLIENTS', 'OPERATIONS', 'CASH',
      'PAYROLL'
    ])
  );
  /*
   * Los reportes con importes de nómina exigen permiso salarial: quien lleva
   * el expediente laboral puede listar la plantilla, no ver cuánto gana cada
   * uno. Sin esta comprobación, un reporte nuevo podría filtrar sueldos por
   * la puerta de atrás.
   */
  for (const code of ['EMPLOYEE_SALARIES'] as const) {
    const report = REPORT_CATALOG.find((item) => item.code === code);
    assert.equal(report?.requiredPermission, 'employees.salary.view');
  }
  for (const code of [
    'PAYROLL_BY_PERIOD', 'PAYROLL_COST',
    'PAYROLL_EARNINGS_DEDUCTIONS', 'EMPLOYEE_PAYROLL_HISTORY'
  ] as const) {
    const report = REPORT_CATALOG.find((item) => item.code === code);
    assert.equal(report?.requiredPermission, 'payroll.view');
  }
  for (const report of REPORT_CATALOG) {
    assert.ok(report.columns.length >= 2, `${report.code} needs columns`);
    assert.deepEqual(report.exportFormats, ['pdf', 'xlsx']);
  }
});

test('detail schemas enforce server pagination, branch UUID and xlsx export', () => {
  const parsed = detailedReportQuerySchema.parse({
    page: '2',
    pageSize: '50',
    branchId: '11111111-1111-4111-8111-111111111111'
  });
  assert.equal(parsed.page, 2);
  assert.equal(parsed.pageSize, 50);
  assert.throws(() => detailedReportQuerySchema.parse({ pageSize: '5000' }));
  assert.equal(
    detailedReportExportQuerySchema.parse({ format: 'xlsx' }).format,
    'xlsx'
  );
  assert.throws(() => detailedReportExportQuerySchema.parse({ format: 'csv' }));
});

test('all report datasets bind tenant, filters, pagination and branch scope', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      return { rows: [] };
    }
  } as unknown as PoolClient;
  for (const code of REPORT_CODES) {
    await detailedReportData(
      client,
      '11111111-1111-4111-8111-111111111111',
      filters,
      code,
      2,
      25
    );
  }
  assert.equal(calls.length, REPORT_CODES.length);
  for (const call of calls) {
    assert.equal(call.params.length, 15);
    assert.equal(call.params[14], false, 'sin permiso de archivo no se leen clientes archivados');
    assert.equal(call.params[0], '11111111-1111-4111-8111-111111111111');
    assert.equal(call.params[12], 25);
    assert.equal(call.params[13], 25);
    assert.match(call.sql, /LIMIT \$13 OFFSET \$14/);
  }
  assert.ok(calls.some((call) => call.sql.includes('payment_promises')));
  assert.ok(calls.some((call) => call.sql.includes('collection_branch_id')));
  assert.ok(calls.some((call) => call.sql.includes('servicing_branch_id')));
  assert.ok(calls.some((call) => call.sql.includes('accounting_journal_lines')));
  assert.ok(calls.some((call) => call.sql.includes('cash_registers')));
  assert.ok(calls.some((call) => call.sql.includes('cash_movements')));
  assert.ok(calls.some((call) => call.sql.includes("payment_type::text='PRINCIPAL'")));
  assert.ok(calls.some((call) => call.sql.includes('loan_workouts')));
});

test('mobile report options omit unused tenant-wide catalogs', async () => {
  let sql = '';
  const client = {
    async query(statement: string) {
      sql = statement;
      return {
        rows: [{
          value: { products: [], users: [], clients: [], branches: [] }
        }]
      };
    }
  } as unknown as PoolClient;

  await detailedReportOptions(
    client,
    '11111111-1111-4111-8111-111111111111',
    { products: true, users: false, clients: false, branches: false }
  );

  assert.match(sql, /FROM loan_products/);
  assert.doesNotMatch(sql, /FROM memberships/);
  assert.doesNotMatch(sql, /FROM clients/);
  assert.doesNotMatch(sql, /FROM branches/);
});

test('catalog excludes business modules that do not exist in AlgoCredito', () => {
  const codes = new Set(REPORT_CODES as readonly string[]);
  for (const unsupported of [
    'SALES', 'SALES_MONTHLY', 'PURCHASES', 'PURCHASES_MONTHLY',
    'INVENTORY', 'INVENTORY_ALERTS', 'PRODUCT_EXPIRATION', 'SUPPLIERS'
  ]) {
    assert.equal(codes.has(unsupported), false, unsupported);
  }
  assert.equal(REPORT_CATALOG.find((item) => item.code === 'GENERAL_BALANCE')
    ?.requiredPermission, 'accounting.view');
  assert.equal(REPORT_CATALOG.find((item) => item.code === 'GENERAL_BALANCE')
    ?.requiredExportPermission, 'accounting.export');
  assert.equal(REPORT_CATALOG.find((item) => item.code === 'CASH_REGISTERS')
    ?.requiredPermission, 'cash.reports.view');
  assert.equal(REPORT_CATALOG.find((item) => item.code === 'LOAN_WORKOUTS')
    ?.requiredPermission, 'workouts.view');
});

test('sensitive reports require module permission and enabled Caja', () => {
  const auth = { permissions: ['reports.view', 'reports.export'] } as any;
  const generalBalance = REPORT_CATALOG.find((item) =>
    item.code === 'GENERAL_BALANCE'
  )!;
  const cashRegisters = REPORT_CATALOG.find((item) =>
    item.code === 'CASH_REGISTERS'
  )!;
  assert.equal(reportIsAvailable(auth, generalBalance, true), false);
  assert.equal(reportIsAvailable(auth, cashRegisters, false), false);
  auth.permissions.push('accounting.view', 'cash.reports.view');
  assert.equal(reportIsAvailable(auth, generalBalance, true), true);
  assert.equal(reportIsAvailable(auth, cashRegisters, false), false);
  assert.equal(reportIsAvailable(auth, cashRegisters, true), true);
});

test('professional exports contain filtered report metadata and typed XLSX data', async () => {
  const definition = REPORT_CATALOG[0]!;
  const report = {
    definition,
    organization: {
      name: 'Empresa de Prueba',
      currency: 'DOP',
      timezone: 'America/Santo_Domingo'
    },
    period: {
      from: '2026-08-01',
      to: '2026-08-22',
      operationalDate: '2026-08-22'
    },
    filters: {
      branchId: '11111111-1111-4111-8111-111111111111',
      productId: null
    },
    summary: [
      { label: 'Registros', value: 1, type: 'integer' as const },
      { label: 'Total', value: '9500.00', type: 'money' as const, currency: 'DOP' }
    ],
    rows: [{
      loanNumber: 'PRE-001',
      clientName: 'Ana Pérez',
      status: 'ACTIVE',
      balance: '9500.00',
      overdue: '0.00',
      currency: 'DOP'
    }]
  };
  const pdf = createDetailedReportPdf(report);
  const xlsx = await createDetailedReportXlsx(report);
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(xlsx.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(pdf.includes(Buffer.from('Empresa de Prueba', 'ascii')));
  const workbook = unzipSync(xlsx);
  assert.ok(workbook['xl/workbook.xml']);
  const sheet = strFromU8(workbook['xl/worksheets/sheet1.xml']!);
  assert.match(sheet, /PRE-001/);
  assert.match(sheet, /r="A1"/);
  assert.match(sheet, /r="B2"/);
  assert.match(sheet, /ref="A1:E1"/);
});
