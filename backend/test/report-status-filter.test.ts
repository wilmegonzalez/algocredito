import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { REPORT_CATALOG, STATUS_FILTER_LABELS } from '../src/modules/reports/report-catalog.js';

/*
 * El filtro de estado del catálogo coincide con lo que aplican las consultas:
 * cada reporte que lo ofrece tiene valores, rótulo y nombres para el archivo,
 * y solo lo ofrecen reportes cuya consulta filtra por `$5`.
 */
test('catálogo: filtro de estado coherente con sus valores y nombres', () => {
  for (const report of REPORT_CATALOG) {
    assert.equal(report.supportsStatus, Boolean(report.statusFilter), report.code);
    if (!report.statusFilter) continue;
    assert.ok(report.statusFilter.values.length > 0, report.code);
    assert.ok(report.statusFilter.label.trim(), report.code);
    assert.equal(new Set(report.statusFilter.values).size, report.statusFilter.values.length, report.code);
    for (const value of report.statusFilter.values) {
      assert.ok(STATUS_FILTER_LABELS[value], `${report.code}: falta el nombre de ${value}`);
      assert.match(value, /^[A-Z][A-Z0-9_]{0,39}$/, report.code);
    }
  }
});

test('catálogo: los reportes con estado son los que la consulta filtra', () => {
  const repository = readFileSync(new URL('../src/modules/reports/reports.repository.ts', import.meta.url), 'utf8');
  // Cada familia de consulta que usa `$5` como estado sigue existiendo.
  for (const fragment of ['installment.status::text=$5', 'workout.status=$5', 'promise.status=$5',
    'client.status::text=$5', 'disbursement.status=$5', 'register.status=$5', 'status=$5)']) {
    assert.ok(repository.includes(fragment), fragment);
  }
  const collections = readFileSync(new URL('../src/modules/reports/report-credit-source.ts', import.meta.url), 'utf8');
  assert.ok(collections.includes("($10='' OR a.status=$10)"), 'Acuerdos filtra por estado.');
  const withStatus = REPORT_CATALOG.filter((report) => report.supportsStatus).map((report) => report.code).sort();
  assert.deepEqual(withStatus, [
    'ACCOUNT_BALANCES', 'ACCOUNT_LIFECYCLE', 'ACCOUNT_MOVEMENTS', 'CASH_MOVEMENTS', 'CASH_REGISTERS', 'CLIENTS', 'COLLECTIONS_PERIOD', 'COLLECTION_COHORT_EFFECTIVENESS', 'COLLECTION_PROJECTION',
    'DELINQUENT_CLIENTS', 'DISBURSEMENTS', 'ECONOMIC_GROUP_EXPOSURE', 'ENDING_SOON', 'INSTALLMENTS', 'LOANS', 'LOAN_WORKOUTS',
    'OVERDUE_LOANS', 'PAYMENTS_RECEIVED', 'PAYMENT_AGREEMENTS', 'PAYMENT_PROMISES', 'PAYMENT_RECONCILIATION', 'PORTFOLIO',
    'PORTFOLIO_LEDGER_OBSERVATIONS', 'PORTFOLIO_OBSERVATION_SERIES'
  ]);
});
