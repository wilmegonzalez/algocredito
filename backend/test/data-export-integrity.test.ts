import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { csvCell, csvReportCell, toCsv } from '../src/modules/exports/export-catalog.js';
import { createDetailedReportXlsx } from '../src/modules/reports/report-export.service.js';

/*
 * Serialización de exportaciones: lo que la auditoría de intercambio de datos
 * comprobó sin base de datos. Cifras, fórmulas y caracteres que una hoja de
 * cálculo no acepta.
 */

const sheetOf = (buffer: Buffer) => strFromU8(unzipSync(new Uint8Array(buffer))['xl/worksheets/sheet1.xml']!);

// XML 1.0 no admite estos caracteres; un solo texto con uno de ellos deja el
// libro inservible («Excel encontró contenido que no se puede leer»).
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/;

test('un texto con caracteres de control no corrompe el libro XLSX', async () => {
  const buffer = await createDetailedReportXlsx({
    definition: {
      code: 'CLIENTS', title: 'Clientes\u0007',
      columns: [
        { key: 'clientName', label: 'Cliente', type: 'text' },
        { key: 'balance', label: 'Saldo', type: 'money' }
      ]
    } as never,
    organization: { name: 'Empresa\u000b', timezone: 'America/Santo_Domingo', currency: 'DOP' } as never,
    period: { from: '2026-10-01', to: '2026-10-08', operationalDate: '2026-10-08' },
    filters: { search: 'nota\u0001' },
    summary: [{ label: 'Total\u001f', value: '10.00', type: 'money' }] as never,
    rows: [
      { clientName: 'Ana\u0000 Pérez\u0008', balance: '1500.25' },
      { clientName: 'Línea\tcon\ttab\ny salto', balance: '-20.10' }
    ]
  } as never);
  const sheet = sheetOf(buffer);
  assert.equal(XML_INVALID.test(sheet), false, 'la hoja no contiene caracteres inválidos en XML');
  assert.ok(sheet.includes('Ana Pérez'), 'el texto legible se conserva');
  assert.ok(sheet.includes('Línea\tcon\ttab\ny salto'), 'TAB y salto de línea son XML válido y se conservan');
  assert.ok(sheet.includes('<v>1500.25</v>') && sheet.includes('<v>-20.1</v>'), 'los importes siguen siendo cifras');
});

test('los textos XLSX nunca son fórmulas', async () => {
  const buffer = await createDetailedReportXlsx({
    definition: { code: 'CLIENTS', title: 'Clientes', columns: [{ key: 'name', label: 'Cliente', type: 'text' }] } as never,
    organization: { name: 'Empresa', timezone: 'America/Santo_Domingo' } as never,
    period: { from: '2026-10-01', to: '2026-10-08', operationalDate: '2026-10-08' },
    filters: {},
    summary: [],
    rows: [{ name: '=HYPERLINK("http://x","y")' }, { name: '+1+1' }, { name: '@SUM(1,1)' }]
  } as never);
  const sheet = sheetOf(buffer);
  assert.equal(/<f>/.test(sheet), false, 'ninguna celda lleva fórmula');
  assert.ok(sheet.includes('t="inlineStr"'), 'los textos van como cadena');
});

test('CSV del catálogo: una cifra negativa sigue siendo cifra y un texto no es fórmula', () => {
  const csv = toCsv(
    [{ key: 'difference', label: 'Diferencia' }, { key: 'client', label: 'Cliente' }],
    [{ difference: '-50.50', client: '-SUM(A1:A2)' }],
    true
  );
  const [, line] = csv.replace(/^﻿/, '').split('\n');
  assert.equal(line, `"-50.50";"'-SUM(A1:A2)"`);
});

test('neutralización de fórmulas: variantes iniciales', () => {
  for (const payload of ['=1+1', '+1+1', '-1+1', '@SUM(1,1)', '\t=1+1', '\r=1+1']) {
    assert.ok(csvCell(payload).startsWith(`"'`), JSON.stringify(payload));
    assert.ok(csvReportCell(payload).startsWith(`"'`), JSON.stringify(payload));
  }
  assert.equal(csvCell('Pérez; "Juan"'), '"Pérez; ""Juan"""', 'separador y comillas quedan dentro de la celda');
  assert.equal(csvReportCell('-1000.50'), '"-1000.50"');
  assert.equal(csvReportCell('0.1'), '"0.1"');
});
