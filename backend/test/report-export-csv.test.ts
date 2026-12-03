import assert from 'node:assert/strict';
import test from 'node:test';
import { createReportCsv, exportColumns, renderDetailedReport } from '../src/modules/reports/report-export.service.js';
import { unzipSync, strFromU8 } from 'fflate';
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

test('los tres formatos usan las columnas seleccionadas y conservan los tipos y la moneda', async () => {
  const definition = REPORT_BY_CODE.get('DISBURSEMENTS')!;
  const report = {
    definition,
    organization: { name: 'Institución sintética', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-01-01', to: '2026-01-31', operationalDate: '2026-01-31' },
    filters: { Estado: 'Confirmado' },
    summary: [{ label: 'Total', value: '-123.45', type: 'money' as const, currency: 'USD' }],
    selectedColumns: ['operationalDate', 'clientName', 'amount'],
    rows: [
      { operationalDate: '2026-01-18', clientName: '  =1+1', loanNumber: 'NO-EXPORTAR', amount: '-123.45', currency: 'USD' },
      { operationalDate: '2026-01-19', clientName: 'José "Silva"', amount: '22.00', currency: 'DOP' }
    ]
  };
  const csv = await renderDetailedReport(report, 'csv');
  const csvText = csv.buffer.toString('utf8');
  assert.equal(csv.mime, 'text/csv; charset=utf-8');
  assert.equal(csvText.codePointAt(0), 0xfeff);
  assert.match(csvText, /"Moneda"\r\n/);
  assert.match(csvText, /"2026-01-18";"'  =1\+1";"-123.45";"USD"/);
  assert.match(csvText, /"José ""Silva"""/);
  assert.doesNotMatch(csvText, /NO-EXPORTAR/);
  const xlsx = await renderDetailedReport(report, 'xlsx');
  const sheet = strFromU8(unzipSync(xlsx.buffer)['xl/worksheets/sheet1.xml']!);
  assert.match(sheet, /s="5"><v>46040<\/v>/);
  assert.match(sheet, /<v>-123.45<\/v>/);
  assert.match(sheet, /USD/);
  assert.doesNotMatch(sheet, /<f>|NO-EXPORTAR/);
  const pdf = await renderDetailedReport({ ...report, rows: Array.from({ length: 80 }, () => report.rows[0]!) }, 'pdf');
  const pdfText = pdf.buffer.toString('latin1');
  assert.equal(pdf.mime, 'application/pdf');
  assert.match(pdfText, /Confirmado/);
  assert.match(pdfText, /-123.45/);
  assert.doesNotMatch(pdfText, /NO-EXPORTAR/);
  assert.ok((pdfText.match(/\(Moneda\) Tj/g) ?? []).length > 1, 'encabezados repetidos');
});

test('los archivos de conciliación 221 conservan el identificador, el estado y el importe firmado', async () => {
  const definition = REPORT_BY_CODE.get('BANK_RECONCILIATION')!;
  const report = {
    definition,
    organization: { name: 'Empresa sintética', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-11-01', to: '2026-11-30', operationalDate: '2026-11-30' },
    filters: {},
    summary: [],
    rows: [{ transactionId: 'Y221', status: 'Conciliada', amount: '-1.00', currency: 'DOP' }]
  };
  const csv = (await renderDetailedReport(report, 'csv')).buffer.toString('utf8');
  const line = csv.split(/\r?\n/).find(row => row.includes('"Y221"'));
  assert.match(line ?? '', /"Conciliada".*"DOP".*"-1\.00"/);
  const xlsx = (await renderDetailedReport(report, 'xlsx')).buffer;
  const sheet = strFromU8(unzipSync(xlsx)['xl/worksheets/sheet1.xml']!);
  const row = sheet.match(/<row\b[^>]*>.*?<\/row>/gs)?.find(item => item.includes('Y221'));
  assert.match(row ?? '', /Conciliada.*DOP.*<v>-1<\/v>/);
  const pdf = (await renderDetailedReport(report, 'pdf')).buffer.toString('latin1');
  assert.match(pdf, /^%PDF-/);
  assert.match(pdf, /\(Y221\)/);
  assert.match(pdf, /\(Conciliada\)/);
  assert.match(pdf, /-1\.00/);
});


test('el reporte 27 conserva la reserva por moneda al corte en CSV, Excel y PDF', async () => {
  const report = {
    definition: REPORT_BY_CODE.get('SAVINGS_INTEREST_ACTIVITY')!,
    organization: { name: 'Institución sintética', currency: 'DOP', timezone: 'America/Santo_Domingo' },
    period: { from: '2026-01-01', to: '2026-01-31', operationalDate: '2026-01-31' },
    filters: {},
    summary: [{ label: 'Interés reservado al corte', value: '173.42', type: 'money' as const, currency: 'USD' }],
    rows: [{ month: '2026-01-01', currency: 'DOP', accrued: '23.45' }]
  };
  const csv = (await renderDetailedReport(report, 'csv')).buffer.toString('utf8');
  assert.match(csv, /"Interés reservado al corte";"173\.42";"USD"/);
  const csvRows = csv.trim().split('\r\n');
  assert.equal(new Set(csvRows.map(row => row.split(';').length)).size, 1);
  const xlsx = unzipSync((await renderDetailedReport(report, 'xlsx')).buffer);
  const sheet = strFromU8(xlsx['xl/worksheets/sheet1.xml']!);
  assert.match(sheet, /Interés reservado al corte/);
  assert.match(sheet, /<v>173.42<\/v>/);
  assert.match(sheet, />USD</);
  const pdf = (await renderDetailedReport(report, 'pdf')).buffer.toString('latin1');
  assert.match(pdf, /USD 173\.42/);
});
