import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { moduleReportsFor } from '../src/modules/reports/r3-module-catalog.js';
import { complianceRepository } from '../src/modules/compliance/compliance.repository.js';
import { exportCoverage } from '../src/modules/compliance/screening.service.js';
import { exportManagementReport } from '../src/modules/compliance/program.service.js';
import { statementQuerySchema } from '../src/modules/financial-reporting/financial-reporting.schemas.js';
import { exportTable } from '../src/modules/financial-reporting/financial-reporting.service.js';
import { renderDetailedReport } from '../src/modules/reports/report-export.service.js';

function request(permissions: string[], mode = 'ALL', roleCode = 'CUSTOM') {
  return {
    auth: { tenantId: 't1', userId: 'u1', roleCode, permissions },
    branchContext: { mode, canViewAll: mode === 'ALL' },
    query: {}
  } as unknown as Request;
}

test('el catálogo general oculta accesos restringidos aunque la sesión pueda ver C5 y C6', async () => {
  assert.deepEqual(await moduleReportsFor(request([
    'reports.view', 'compliance.investigations.view', 'compliance.reports.view'
  ])), []);
  const accounting = await moduleReportsFor(request(['accounting.view', 'fiscal.view'], 'SINGLE'));
  assert.ok(accounting.some(view => view.id === '40-diario'));
  assert.ok(accounting.some(view => view.id === '40-mayor'));
  assert.ok(accounting.every(view => view.id !== '43'));
});

test('Contabilidad respeta el alcance de cartera efectivo con cualquier nombre de rol', async () => {
  const permissions = ['accounting.view'];
  const unrestricted = await moduleReportsFor(request(permissions));
  assert.ok(unrestricted.some(view => view.id === '40-mayor'));
  for (const roleCode of ['COLLECTOR', 'CUSTOM']) {
    assert.deepEqual(await moduleReportsFor(request(permissions, 'ALL', roleCode)), unrestricted);
    assert.deepEqual(
      await moduleReportsFor(request([...permissions, 'portfolio.assigned'], 'ALL', roleCode)),
      []
    );
  }
});

test('C7 consulta la autoridad institucional y audita solo una exportación autorizada', async (t) => {
  let allowed = false;
  const events: unknown[][] = [];
  t.mock.method(complianceRepository, 'withTenant', async (tenant: string, work: (client: PoolClient) => Promise<unknown>) => {
    assert.equal(tenant, 't1');
    return work({
      async query(sql: string, params: unknown[]) {
        if (sql.includes('set_config')) return { rows: [] };
        if (sql.includes('compliance_program_allowed_204')) {
          assert.deepEqual(params, ['t1', 'u1', 'compliance.view']);
          return { rows: [{ allowed }] };
        }
        if (sql.includes('WITH items')) {
          assert.deepEqual(params, ['t1', 2026]);
          return { rows: [{ organizationName: 'Sintética', timezone: 'America/Santo_Domingo', today: '2026-11-30',
            totals: [{ kind: 'CONTROL', status: 'ACTIVE', total: 3, overdue: 1 }],
            policyCounts: [{ status: 'APPROVED', total: 2 }] }] };
        }
        if (sql.includes('INSERT INTO compliance_audit_events')) {
          events.push(params);
          return { rows: [] };
        }
        throw new Error(sql);
      }
    } as unknown as PoolClient);
  });
  assert.deepEqual(await moduleReportsFor(request(['compliance.view'])), []);
  allowed = true;
  assert.deepEqual((await moduleReportsFor(request(['compliance.view']))).map(view => view.id), ['49']);
  const denied = request(['compliance.view']);
  denied.query = { format: 'csv', year: '2026' };
  await assert.rejects(() => exportManagementReport(denied), { status: 403 });
  const permitted = request(['compliance.view', 'reports.export']);
  permitted.query = denied.query;
  const file = await exportManagementReport(permitted);
  assert.equal(file.fileName, 'programa-anual-2026.csv');
  assert.match(file.buffer.toString('utf8'), /"2026";"CONTROL";"ACTIVE";"3";"1"/);
  assert.match(file.buffer.toString('utf8'), /"2026";"POLICY_VERSION";"APPROVED";"2";""/);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.[2], 'PROGRAM_REPORT_EXPORTED');
  assert.deepEqual(JSON.parse(String(events[0]?.[5])), { year: 2026, format: 'csv', rowCount: 2 });
});

test('los libros aceptan CSV y conservan la proyección e importes del mayor', async () => {
  assert.equal(statementQuerySchema.parse({ format: 'csv', to: '2026-11-30' }).format, 'csv');
  for (const format of ['pdf', 'xlsx']) assert.equal(statementQuerySchema.parse({ format, to: '2026-11-30' }).format, format);
  const table = exportTable('GENERAL_LEDGER', { rows: [
    { date: '2026-11-01', entryNumber: '001', description: '=nota', debit: '0.00', credit: '123.45', runningBalance: '-123.45' }
  ] });
  const csv = await renderDetailedReport({
    definition: { title: 'Mayor', description: 'Mayor', supportsDateRange: true, columns: table.columns },
    organization: { name: 'Sintética', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-11-01', to: '2026-11-30', operationalDate: '2026-11-30' },
    filters: {}, summary: [], rows: table.rows
  }, 'csv');
  assert.equal(csv.mime, 'text/csv; charset=utf-8');
  assert.match(csv.buffer.toString('utf8'), /"001";"'=nota";"0\.00";"123\.45";"-123\.45"/);
});

test('la cobertura de screening exige los dos permisos nativos y el permiso de descarga', async () => {
  for (const permissions of [
    ['reports.export', 'clients.compliance.view'],
    ['reports.export', 'compliance.screening.view'],
    ['clients.compliance.view', 'compliance.screening.view']
  ]) {
    const req = request(permissions);
    req.query = { format: 'csv' };
    await assert.rejects(() => exportCoverage(req), { status: 403, code: 'SCREENING_SCOPE' });
  }
});
