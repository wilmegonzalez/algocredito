import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { strFromU8, unzipSync } from 'fflate';
import { REPORT_BY_CODE, REPORT_CATALOG, REPORT_CODES, SQL_REPORT_CODES } from '../src/modules/reports/report-catalog.js';
import {
  createDetailedReportPdf,
  createDetailedReportXlsx,
  renderDetailedReport
} from '../src/modules/reports/report-export.service.js';
import {
  detailedReportData,
  detailedReportOptions
} from '../src/modules/reports/reports.repository.js';
import { readDetailedExport, reportIsAvailable } from '../src/modules/reports/reports.service.js';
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

test('professional catalog exposes every requested report with PDF, XLSX and CSV', () => {
  // Contrato acumulado de lectores, incluidas las vistas complementarias R4.1-A.
  assert.equal(REPORT_CATALOG.length, 73);
  assert.deepEqual(REPORT_CATALOG.map((item) => item.code), REPORT_CODES);
  assert.deepEqual(
    new Set(REPORT_CATALOG.map((item) => item.category)),
    new Set([
      'LOANS', 'COLLECTIONS', 'PAYMENTS', 'CLIENTS', 'OPERATIONS', 'CASH',
      'PAYROLL', 'SAVINGS', 'RECONCILIATION'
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
    assert.deepEqual(report.exportFormats, ['pdf', 'xlsx', 'csv']);
  }
});

test('detail schemas enforce server pagination, branch UUID and supported formats', () => {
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
  assert.equal(detailedReportExportQuerySchema.parse({ format: 'csv' }).format, 'csv');
  assert.throws(() => detailedReportExportQuerySchema.parse({ format: 'html' }));
});

test('detail exports resolve an end-only historical period in the month of the cutoff', async () => {
  const observed: unknown[][] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      if (sql.includes('financial_organizations_177 WHERE id')) {
        return { rows: [{ name: 'Empresa sintética', currency: 'DOP', timezone: 'America/Santo_Domingo',
          operationalDate: '2026-12-02', cashModuleEnabled: true }] };
      }
      if (sql.includes('LIMIT $13 OFFSET $14')) {
        observed.push(params.slice(1, 3));
        return { rows: [{ loanNumber: 'AC-R41B-001', status: 'ACTIVE', balance: '13.75', currency: 'DOP', _total: 1 }] };
      }
      if (sql.includes('FROM stored_files')) return { rows: [] };
      return { rows: [{ value: { products: [], users: [], clients: [], branches: [] } }] };
    }
  } as unknown as PoolClient;
  const actor = { tenantId: 'tenant', userId: filters.currentUserId, role: 'ADMIN' as const,
    roleCode: 'CUSTOM', permissions: ['reports.view', 'reports.export'] };
  const branch = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };
  const definition = REPORT_BY_CODE.get('LOANS')!;
  for (const format of ['pdf', 'xlsx', 'csv'] as const) {
    const query = detailedReportExportQuerySchema.parse({ to: '2026-11-21', format });
    const { report } = await readDetailedExport(client, actor, branch, definition, query, 50);
    assert.deepEqual(report.period, { from: '2026-11-01', to: '2026-11-21', operationalDate: '2026-12-02' });
    const { buffer } = await renderDetailedReport(report, format);
    const contents = format === 'xlsx'
      ? strFromU8(unzipSync(buffer)['xl/worksheets/sheet1.xml']!)
      : buffer.toString(format === 'pdf' ? 'latin1' : 'utf8');
    assert.match(contents, /AC-R41B-001/);
    assert.match(contents, /13\.75/);
  }
  assert.deepEqual(observed, Array.from({ length: 3 }, () => ['2026-11-01', '2026-11-21']));
  const futureStart = detailedReportExportQuerySchema.parse({ from: '2026-12-03', format: 'csv' });
  await assert.rejects(readDetailedExport(client, actor, branch, definition, futureStart, 50),
    { status: 400, code: 'REPORT_DATE_RANGE_INVALID' });
});

test('all report datasets bind tenant, filters, pagination and branch scope', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      return { rows: [] };
    }
  } as unknown as PoolClient;
  for (const code of SQL_REPORT_CODES) {
    await detailedReportData(
      client,
      '11111111-1111-4111-8111-111111111111',
      filters,
      code,
      2,
      25
    );
  }
  assert.equal(calls.length, SQL_REPORT_CODES.length);
  for (const call of calls) {
    assert.equal(call.params.length, call.sql.includes('client.party_type=$16') ? 16 : 15);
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

test('economic exposure needs credit, compliance, client and institutional access', () => {
  const report = REPORT_CATALOG.find(item => item.code === 'ECONOMIC_GROUP_EXPOSURE')!;
  const permissions = ['reports.view', 'loans.view', 'clients.view', 'clients.compliance.view', 'branches.view-all'];
  const auth = { tenantId: 'tenant', userId: 'reviewer', role: 'CUSTOM', roleCode: 'CUSTOM', permissions } as const;
  assert.equal(reportIsAvailable({ ...auth, permissions }, report, true), true);
  for (const missing of permissions.slice(1)) {
    assert.equal(reportIsAvailable({ ...auth, permissions: permissions.filter(key => key !== missing) }, report, true), false, missing);
  }
  assert.equal(reportIsAvailable({ ...auth, permissions: [...permissions, 'portfolio.assigned'] }, report, true), false);
  assert.equal(reportIsAvailable({ ...auth, roleCode: 'COLLECTOR', permissions }, report, true), true);
  assert.equal(reportIsAvailable({ ...auth, permissions: [...permissions, 'clients.scope.portfolio'] }, report, true), false);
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

test('rentabilidad gerencial usa saldos de apertura y cierre y deja los ratios sin cobertura en blanco', async () => {
  const { readProfitabilityReport } = await import('../src/modules/reports/report-profitability-source.js');
  const client = { query: async (statement: string) => {
    if (statement.includes('to_regclass')) return { rows: [{ available: false }] };
    if (statement.includes('financial_organizations_177')) return { rows: [{ initialized: true, baseCurrency: 'DOP' }] };
    if (statement.includes('accounting_adoptions')) return { rows: [{ start: '2026-07-20' }] };
    if (statement.includes('accounting_chart_of_accounts')) return { rows: [
      { id: 'a', accountType: 'ASSET' }, { id: 'l', accountType: 'LIABILITY' },
      { id: 'i', accountType: 'INCOME' }, { id: 'e', accountType: 'EXPENSE' }
    ] };
    if (statement.includes("e.operation_type <> 'FISCAL_YEAR_CLOSE'")) {
      return { rows: [{ accountId: 'i', r0: '-100', r1: '0' }, { accountId: 'e', r0: '20', r1: '0' }] };
    }
    assert.match(statement, /accounting_journal_lines/);
    return { rows: [{ accountId: 'a', r0: '1000', r1: '1400', r2: '0', r3: '0' },
      { accountId: 'l', r0: '-500', r1: '-700', r2: '0', r3: '0' }] };
  } } as unknown as PoolClient;
  const data = await readProfitabilityReport(client, 'tenant', filters, 1, 10);
  assert.equal(data.rows[0]?.coverageFrom, '2026-07-20');
  assert.equal(data.rows[0]?.openingDate, '2026-07-31');
  assert.equal(data.rows[0]?.netResult, '80.00');
  assert.equal(data.rows[0]?.averageAssets, '1200.00');
  assert.equal(data.rows[0]?.averageEquity, '600.00');
  assert.equal(data.rows[0]?.roa, '6.67');
  assert.equal(data.rows[0]?.roe, '13.33');
  assert.equal(data.rows[0]?.margin, null);
  assert.equal(data.rows[0]?.efficiency, null);
  assert.equal(data.rows[1]?.roa, null);
  assert.equal(data.rows[1]?.status, 'Cobertura contable insuficiente');
  const firstCovered = await readProfitabilityReport(client, 'tenant', { ...filters, from: '2026-07-20' }, 1, 10);
  assert.equal(firstCovered.rows[0]?.netResult, '80.00');
  assert.equal(firstCovered.rows[0]?.averageAssets, null);
  assert.equal(firstCovered.rows[0]?.roa, null);
  assert.match(firstCovered.rows[0]?.status ?? '', /Apertura no acreditada/);
});

test('margen y eficiencia utilizan el mismo ingreso bruto y fallan si falta clasificación', async () => {
  const { classifiedProfitability } = await import('../src/modules/reports/report-profitability-source.js');
  const chart = [
    { id: 'interest', accountType: 'INCOME' }, { id: 'funding', accountType: 'EXPENSE' },
    { id: 'other', accountType: 'INCOME' }, { id: 'operating', accountType: 'EXPENSE' },
    { id: 'lossAllowance', accountType: 'EXPENSE' }
  ].map(account => ({ ...account, parentId: null, name: '', code: '', normalBalance: 'CREDIT' as const,
    accountType: account.accountType as 'INCOME' | 'EXPENSE' }));
  const amounts = new Map([['interest', -10000n], ['funding', 2000n], ['other', -2000n],
    ['operating', 2500n], ['lossAllowance', 3000n]]);
  const version = { version: 2, effectiveOn: '2026-08-01', classifications: {
    interest: 'INTEREST_INCOME', funding: 'INTEREST_EXPENSE', other: 'OTHER_GROSS_INCOME',
    operating: 'OPERATING_EXPENSE', lossAllowance: 'EXCLUDED'
  } as const };
  assert.deepEqual(classifiedProfitability(chart, amounts, version), {
    methodologyVersion: 2, netInterest: '80.00', grossIncome: '100.00', operatingExpense: '25.00',
    margin: '80.00', efficiency: '25.00'
  });
  assert.equal(classifiedProfitability(chart, amounts, { ...version, classifications: {} }), null);
  assert.equal(classifiedProfitability(chart, new Map([['interest', 400n]]), version)?.efficiency, null);
});

test('rentabilidad toma la apertura adoptada y suma los tramos de metodologías aprobadas', async () => {
  const { readProfitabilityReport } = await import('../src/modules/reports/report-profitability-source.js');
  const chart = [{ id: 'a', accountType: 'ASSET' }, { id: 'l', accountType: 'LIABILITY' },
    { id: 'i', accountType: 'INCOME' }, { id: 'e', accountType: 'EXPENSE' }];
  const client = { query: async (sql: string, params: unknown[]) => {
    if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
    if (sql.includes('financial_organizations_177')) return { rows: [{ initialized: true, baseCurrency: 'DOP' }] };
    if (sql.includes('accounting_adoptions')) return { rows: [{ start: '2026-08-01', openingEntry: 'opening' }] };
    if (sql.includes('accounting_chart_of_accounts')) return { rows: chart };
    if (sql.includes('report_profitability_methodologies')) return { rows: [
      { version: 2, effectiveOn: '2026-08-11', classifications: { i: 'OTHER_GROSS_INCOME', e: 'OPERATING_EXPENSE' } },
      { version: 1, effectiveOn: '2026-08-01', classifications: { i: 'INTEREST_INCOME', e: 'OPERATING_EXPENSE' } }
    ] };
    if (sql.includes('l.entry_id=$2')) {
      assert.deepEqual(params, ['tenant', 'opening', 'DOP']);
      return { rows: [{ accountId: 'a', signed: '1000.00' }, { accountId: 'l', signed: '-500.00' }] };
    }
    if (sql.includes("e.operation_type <> 'FISCAL_YEAR_CLOSE'")) {
      return { rows: params.includes('2026-08-10')
        ? [{ accountId: 'i', r0: '-60.00', r1: '-40.00' }, { accountId: 'e', r0: '10.00', r1: '30.00' }]
        : [{ accountId: 'i', r0: '-100.00', r1: '0.00' }, { accountId: 'e', r0: '40.00', r1: '0.00' }] };
    }
    return { rows: [{ accountId: 'a', r0: '0', r1: '1400.00', r2: '0', r3: '0' },
      { accountId: 'l', r0: '0', r1: '-700.00', r2: '0', r3: '0' }] };
  } } as unknown as PoolClient;
  const { rows: [row] } = await readProfitabilityReport(client, 'tenant', filters, 1, 10);
  assert.equal(row?.openingDate, '2026-08-01');
  assert.equal(row?.roa, '5.00');
  assert.equal(row?.roe, '10.00');
  assert.equal(row?.margin, '60.00');
  assert.equal(row?.efficiency, '40.00');
  assert.match(row?.status ?? '', /1, 2/);
});
