import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { repository } from '../src/core/database/repository.js';
import { auxiliaryControl, auxiliaryTotals, reconciliationBalance } from '../src/modules/reports/r31-auxiliary-control.service.js';
import { fiscalRegister, fiscalRegisterTotals } from '../src/modules/reports/r31-fiscal-register.service.js';
import { moduleReportsFor } from '../src/modules/reports/r3-module-catalog.js';
import { exportSodReport } from '../src/modules/sod-supervision/sod-supervision.service.js';
import { renderDetailedReport } from '../src/modules/reports/report-export.service.js';
import { strFromU8, unzipSync } from 'fflate';

const branch1 = '11111111-1111-4111-8111-111111111111';
const branch2 = '22222222-2222-4222-8222-222222222222';
const org = { name: 'Institución sintética', day: '2026-11-30', timezone: 'America/Santo_Domingo', currency: 'DOP' };

function request(permissions: string[], query: Record<string, string> = {}, branch: string | null = null) {
  return {
    auth: { userId: 'actor', tenantId: 'empresa', permissions, roleCode: 'CUSTOM' },
    query,
    branchContext: { mode: branch ? 'BRANCH' : 'ALL', branchId: branch, canViewAll: !branch, allowedBranchIds: [branch1] }
  } as unknown as Request;
}

test('los totales de auxiliares conservan moneda, roles ausentes y diferencias compensadas', () => {
  const rows = [
    { auxiliary: 'Préstamos', currency: 'DOP', ...reconciliationBalance('200.01', '200.00') },
    { auxiliary: 'Préstamos', currency: 'DOP', ...reconciliationBalance('100.00', '100.01') },
    { auxiliary: 'Préstamos', currency: 'USD', ...reconciliationBalance('5.00', null) },
    { auxiliary: 'Caja', currency: 'DOP', ...reconciliationBalance('99.00', '99.00') }
  ];
  const [loansDop, loansUsd, cash] = auxiliaryTotals(rows);
  assert.equal(loansDop?.difference, '0.00');
  assert.equal(loansDop?.issues, 2);
  assert.equal(loansDop?.status, 'Requiere revisión');
  assert.equal(loansUsd?.difference, null);
  assert.equal(loansUsd?.ledger, null);
  assert.equal(cash?.status, 'Cuadra');
});

test('el corte histórico sin permiso y la sucursal fuera de alcance se rechazan antes de leer auxiliares', async (t) => {
  t.mock.method(repository, 'withTenant', async (_id: string, work: (db: PoolClient) => Promise<unknown>) =>
    work({ async query(sql: string) {
      assert.match(sql, /financial_organizations_177/);
      return { rows: [org] };
    } } as unknown as PoolClient));
  await assert.rejects(auxiliaryControl.screen(request(['accounting.view'], { asOf: '2026-11-01' })),
    { status: 422, code: 'REPORT_HISTORICAL_CUTOFF_UNAVAILABLE' });
  await assert.rejects(auxiliaryControl.screen(request(['accounting.view'], { branchId: branch2 }, branch1)), { status: 403 });
});

test('el corte histórico concilia Ahorros y Caja en la sucursal elegida y conserva el momento de cartera', async t => {
  const observed = '2026-11-21 08:00:00 UTC';
  t.mock.method(repository, 'withTenant', async (_id: string, work: (db: PoolClient) => Promise<unknown>) =>
    work({ async query(sql: string, args: unknown[]) {
      if (/SELECT name, timezone, currency/.test(sql)) return { rows: [org] };
      if (sql.includes('to_regclass')) return { rows: [{ available: true }] };
      if (sql.includes('FROM report_portfolio_capture_principal_gl s')) {
        assert.deepEqual(args, ['empresa','2026-11-21',branch1,'DOP']);
        return { rows: [] };
      }
      if (sql.includes('report_portfolio_capture_loans')) {
        assert.deepEqual(args, ['empresa','2026-11-21',branch1,'DOP']);
        assert.match(sql, /e\.posted_at<=o\.observed_at/);
        assert.match(sql, /r\.disabled_at>o\.observed_at/);
        return { rows: [{ branchName: 'Centro', currency: 'DOP', account: '1301', subledger: '100.00', ledger: '97.50', observedAt: observed }] };
      }
      assert.deepEqual(args.slice(0, 4), ['empresa','2026-11-21',branch1,'DOP']);
      if (sql.includes('cash_denomination_movements')) {
        assert.match(sql, /v\.reversed_at>=x\.end_at/);
        return { rows: [{ custody: 'CASHIER', branchName: 'Centro', currency: 'DOP', subledger: '8.02', ledger: '8.00' }] };
      }
      if (args[4] === 'CUSTOMER_SAVINGS_INTEREST_PAYABLE') {
        assert.match(sql, /r\.status='EXECUTED' AND r\.operational_date<=\$2::date/);
        assert.match(sql, /reversal\.reversal_of_event_id=a\.accounting_event_id/);
        assert.match(sql, /p\.status IN \('CREDITED','REVERSED'\)/);
        return { rows: [{ branchId: branch1, branchName: 'Centro', currency: 'DOP', subledger: '21.31', ledger: '21.31' }] };
      }
      assert.equal(args[4], 'CUSTOMER_DEPOSITS_LIABILITY');
      assert.match(sql, /m\.operational_date<=\$2::date/);
      assert.match(sql, /GROUP BY l\.branch_id,l\.currency/);
      return { rows: [{ branchId: branch1, branchName: 'Centro', currency: 'DOP', subledger: '49.73', ledger: '48.00' }] };
    } } as unknown as PoolClient));
  const historical = request(['accounting.view','accounting.export','accounts.view','cash.view','loans.view'],
    { asOf: '2026-11-21', branchId: branch1, currency: 'DOP' });
  Object.assign(historical, { branchContext: { mode: 'ALL', branchId: null, canViewAll: true,
    branches: [{ id: branch1, name: 'Centro' }], allowedBranchIds: [branch1] } });
  const projection = await auxiliaryControl.screen(historical);
  assert.equal(projection.period.to, '2026-11-21');
  assert.ok(projection.rows.some(row => row.difference === '1.73'));
  assert.ok(projection.rows.some(row => row.difference === '0.02'));
  assert.ok(projection.rows.some(row => row.account === 'CUSTOMER_SAVINGS_INTEREST_PAYABLE' && row.difference === '0.00'));
  assert.ok(projection.rows.some(row => row.reference === observed && row.ledger === '97.50' && row.difference === '2.50'));
  const details = { ...projection, summary: [] };
  const [csv, xlsx, pdf] = await Promise.all([
    renderDetailedReport(details, 'csv'), renderDetailedReport(details, 'xlsx'), renderDetailedReport(details, 'pdf')
  ]);
  assert.match(csv.buffer.toString('utf8'), /49\.73/);
  assert.match(strFromU8(unzipSync(xlsx.buffer)['xl/worksheets/sheet1.xml']!), /<v>49\.73<\/v>/);
  assert.match(pdf.buffer.toString('latin1'), /49\.73/);
  assert.equal(pdf.buffer.toString('latin1').slice(0, 4), '%PDF');
});

const invoice = { rowType: 'Comprobante', ncf: 'E310000000001', direction: 'ISSUED', status: 'VALID', kind: 'INVOICE',
  type: 'E31', currency: 'DOP', subtotal: '100.01', itbis: '18.00', total: '118.01',
  itbisWithheld: '0.00', isrWithheld: '0.00', selectiveTax: '0.00', otherTaxes: '0.00' };

test('los totales fiscales agrupan tipo y estado y no mezclan monedas ni notas', () => {
  const totals = fiscalRegisterTotals([invoice, invoice, { ...invoice, currency: 'USD' },
    { ...invoice, status: 'VOIDED' }, { ...invoice, kind: 'CREDIT_NOTE', type: 'E34' }]);
  assert.equal(totals.length, 4);
  assert.equal(totals[0]?.['total'], '236.02');
  assert.equal(totals[0]?.count, 2);
  assert.equal(totals[3]?.['total'], '118.01');
});

test('registro fiscal usa una proyección de lectura acotada y compartida por los tres formatos', async (t) => {
  t.mock.method(repository, 'withTenant', async (
    tenantId: string, work: (db: PoolClient) => Promise<unknown>, options: { readOnlySnapshot?: boolean }
  ) => {
    assert.equal(tenantId, 'empresa');
    assert.equal(options.readOnlySnapshot, true);
    return work({ async query(sql: string, params: unknown[]) {
      if (sql.includes('financial_organizations_177')) return { rows: [org] };
      assert.match(sql, /d\.tenant_id=\$1/);
      assert.doesNotMatch(sql, /counterparty_tax_id|void_reason,/);
      assert.deepEqual(params, ['empresa', branch1, '2026-11-01', '2026-11-30', null, null, 'ISSUE', false, null]);
      return { rows: [invoice] };
    } } as unknown as PoolClient);
  });
  const projection = await fiscalRegister.screen(request(['accounting.view', 'fiscal.view', 'fiscal.reports.export'], {}, branch1));
  assert.equal(projection.canExport, true);
  assert.equal(projection.rows.length, 2);
  const detailed = { ...projection, organization: org, summary: [] };
  const csv = (await renderDetailedReport(detailed, 'csv')).buffer.toString('utf8');
  assert.match(csv, /E310000000001/);
  assert.equal(csv.match(/118\.01/g)?.length, 2);
  const xlsx = (await renderDetailedReport(detailed, 'xlsx')).buffer;
  const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
  assert.match(sheet, /E310000000001/);
  assert.equal(sheet.match(/<v>118\.01<\/v>/g)?.length, 2);
  const pdf = (await renderDetailedReport(detailed, 'pdf')).buffer.toString('latin1');
  assert.match(pdf, /^%PDF/);
  assert.equal(pdf.match(/\(118\.01\)/g)?.length, 2);
});

test('el catálogo condiciona SoD al alcance institucional y el archivo requiere permiso de exportación', async () => {
  assert.ok((await moduleReportsFor(request(['audit.view', 'accounting.view']))).some(report => report.id === '50-funciones'));
  assert.ok((await moduleReportsFor(request(['audit.view', 'accounting.view'], {}, branch1))).every(report => report.id !== '50-funciones'));
  await assert.rejects(exportSodReport(request(['audit.view'])), { status: 403, code: 'REPORT_EXPORT_FORBIDDEN' });
});
