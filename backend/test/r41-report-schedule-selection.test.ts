import assert from 'node:assert/strict';
import test from 'node:test';
import { REPORT_BY_CODE, type ReportCode } from '../src/modules/reports/report-catalog.js';
import { SCHEDULABLE_REPORTS } from '../src/modules/reports/report-schedule-access.js';
import { scheduleBranches, scheduleIds } from '../src/modules/reports/report-schedule-selection.js';
import { canExportReport, reportIsAvailable } from '../src/modules/reports/reports.service.js';

const first = '11111111-1111-4111-8111-111111111111';
const north = '22222222-2222-4222-8222-222222222222';
const west = '33333333-3333-4333-8333-333333333333';
const key = '44444444-4444-4444-8444-444444444444';

test('un lote reserva una clave estable y sus hijos quedan vinculados al conjunto de sucursales', () => {
  const ids = scheduleIds(key, [first, north]);
  assert.deepEqual(scheduleIds(key, [north, first]), ids);
  assert.deepEqual(ids[0], { branchId: first, id: key });
  assert.match(ids[1]!.id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){1}8[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.notEqual(scheduleIds(key, [first, north, west])[1]!.id, ids[1]!.id);
  assert.notEqual(scheduleIds(west, [first, north])[1]!.id, ids[1]!.id);
  assert.throws(() => scheduleBranches.parse([north, north]));
  assert.throws(() => scheduleBranches.parse([]));
});

test('solo se programan lectores con alcance por sucursal y los tres formatos', () => {
  assert.equal(SCHEDULABLE_REPORTS.size, 53);
  for (const code of SCHEDULABLE_REPORTS) {
    const definition = REPORT_BY_CODE.get(code);
    assert.equal(definition?.supportsBranch, true, code);
    assert.deepEqual(definition?.exportFormats, ['pdf','xlsx','csv'], code);
  }
  const scheduled: ReadonlySet<string> = SCHEDULABLE_REPORTS;
  for (const code of ['ROS', 'RTE', 'INVESTIGATIONS', 'INSTITUTIONAL_PROFITABILITY', 'PROVISION_ALLOWANCE_BALANCE',
    'ECONOMIC_GROUP_EXPOSURE', 'COLLATERAL_COVERAGE', 'SAVINGS_INSURED_COVERAGE', 'COLLECTION_GOAL_ATTAINMENT', 'COLLECTION_APPROVED_REVISIONS']) {
    assert.ok(!scheduled.has(code), code);
  }
});

test('programar lectores contables o de Caja conserva los permisos diferenciados del lector', () => {
  const actor = { tenantId: first, userId: north, role: 'ADMIN' as const, roleCode: 'CUSTOM',
    permissions: ['reports.view', 'reports.export'] };
  const cases: Array<{ code: ReportCode; read: string[]; exportPermission?: string }> = [
    { code: 'CROSS_LOAN_RECOVERY', read: ['loans.view', 'payments.view', 'collections.view'] },
    { code: 'LOAN_LOSS_PROVISIONS', read: ['accounting.view'], exportPermission: 'accounting.export' },
    { code: 'BANK_RECONCILIATION', read: ['accounting.view'], exportPermission: 'accounting.export' },
    { code: 'COLLECTION_COHORT_RECONCILIATION', read: ['collections.view', 'accounting.view'], exportPermission: 'accounting.export' },
    { code: 'CASH_AUDITS', read: ['cash.view', 'cash.audits.resolve'] },
    { code: 'CASH_SESSION_RECONCILIATION', read: ['cash.view', 'cash.sessions.review'] }
  ];
  for (const { code, read, exportPermission } of cases) {
    assert.ok(SCHEDULABLE_REPORTS.has(code), code);
    const definition = REPORT_BY_CODE.get(code)!;
    assert.equal(reportIsAvailable(actor, definition, true), false, code);
    const reader = { ...actor, permissions: [...actor.permissions, ...read] };
    assert.equal(reportIsAvailable(reader, definition, true), true, code);
    assert.equal(canExportReport(reader, definition), !exportPermission, code);
    if (exportPermission) {
      assert.equal(canExportReport({ ...reader, permissions: [...reader.permissions, exportPermission] }, definition), true, code);
    }
  }
});
