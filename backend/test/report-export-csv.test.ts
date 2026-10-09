import assert from 'node:assert/strict';
import test from 'node:test';
import { createReportCsv, exportColumns } from '../src/modules/reports/report-export.service.js';
import { REPORT_BY_CODE } from '../src/modules/reports/report-catalog.js';

/*
 * El CSV del reporte general lleva nombres de clientes y cobradores, que
 * escribe la gente. Una celda que empieza por =, +, - o @ se ejecuta como
 * fórmula al abrirla en una hoja de cálculo; el formateador canónico de
 * exportaciones (`exports/export-catalog.csvCell`) ya la neutraliza.
 */
test('el CSV del reporte general neutraliza fórmulas en textos de usuarios', () => {
  const csv = createReportCsv({
    organization: { name: 'Empresa', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-09-01', to: '2026-09-30', operationalDate: '2026-09-15' },
    portfolio: [], collections: [],
    cashFlow: [{ date: '2026-09-10', currency: 'DOP', inflow: '0.00', outflow: '500.00', net: '-500.00' }],
    loansByStatus: [],
    collectors: [{ name: '=HYPERLINK("http://x")', currency: 'DOP', assignedLoans: 1,
      assignedClients: 1, payments: 0, collected: '0.00', overdue: '0.00' }],
    delinquentClients: [{ name: '+cmd|calc', loanNumber: 'P-1', currency: 'DOP',
      daysOverdue: 3, overdue: '10.00' }],
    reversals: []
  }).toString('utf8');
  assert.match(csv, /"'=HYPERLINK\(""http:\/\/x""\)"/);
  assert.match(csv, /"'\+cmd\|calc"/);
  assert.doesNotMatch(csv, /;"=HYPERLINK|^"=HYPERLINK/m);
  // Un neto negativo es una cifra, no una fórmula: se conserva.
  assert.match(csv, /"-500\.00"/);
});

test('PDF y Excel llevan la moneda de cada fila cuando el reporte tiene importes', () => {
  const definition = REPORT_BY_CODE.get('DISBURSEMENTS')!;
  const organization = { currency: 'DOP' };
  const mixed = exportColumns({ definition, organization,
    rows: [{ amount: '100.00', currency: 'DOP' }, { amount: '100.00', currency: 'USD' }] });
  assert.deepEqual(mixed.at(-1), { key: 'currency', label: 'Moneda', type: 'text' });
  const foreign = exportColumns({ definition, organization, rows: [{ amount: '1.00', currency: 'USD' }] });
  assert.equal(foreign.at(-1)?.key, 'currency');
  assert.equal(exportColumns({ definition, organization, rows: [{ amount: '1.00', currency: 'DOP' }] }).length,
    definition.columns.length, 'todo en la moneda de la empresa: el formato de siempre');
  const employees = REPORT_BY_CODE.get('EMPLOYEES')!;
  assert.equal(exportColumns({ definition: employees, organization, rows: [{ currency: 'USD' }] }).length,
    employees.columns.length, 'sin importes no se añade la moneda');
});
