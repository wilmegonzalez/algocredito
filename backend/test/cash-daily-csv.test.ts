import assert from 'node:assert/strict';
import test from 'node:test';

/*
 * CSV del resumen diario de Caja: los textos que vienen de datos de negocio
 * (sucursal, persona que cobró, método, caja, canal) pasan por la protección
 * canónica contra fórmulas; los importes y cantidades siguen siendo cifras.
 */

/** Lector CSV mínimo (RFC 4180): comillas dobles, comas y saltos dentro. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') { row.push(cell); cell = ''; }
    else if (character === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += character;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const item = (name: unknown, total: unknown, paymentCount: unknown = 1) =>
  ({ name, currency: 'DOP', paymentCount, total });

const report = {
  operationalDate: '2026-10-07',
  currencies: [{
    currency: 'DOP', paymentCount: 3, total: '1500.00', openSessions: 0, pendingSessions: 1,
    paymentsWithoutSession: 0, latePayments: 0, pendingDifferences: 0, pendingDeposits: 0,
    reversals: 0, shortages: '-1000.50', overages: '0.00'
  }],
  breakdown: {
    branches: [item('=1+1', '100.00'), item('Juan, Pérez', '0')],
    users: [item('+SUM(1,2)', '200.00'), item('Caja "Principal"', '-25.10')],
    methods: [item('@SUM(1,2)', '300.00'), item(null, '', null)],
    registers: [item('-SUM(A1:A2)', '400.00'), item('línea uno\nlínea dos', '1.5')],
    channels: [item('\tTAB', '500.00'), item('\r=1+1', '600.00'), item('José / Crédito / RD$', '700.00')]
  }
};

test('CSV diario de Caja: neutraliza fórmulas en textos y conserva cifras y CSV estándar', async () => {
  const { dailySummaryCsv } = await import('../src/modules/cash/cash.service.js');
  const csv = dailySummaryCsv(report as never);
  assert.ok(csv.startsWith('﻿'), 'conserva el BOM');
  const rows = parseCsv(csv.slice(1));
  const byName = new Map(rows.map((row) => [row[1], row]));

  // Fórmulas: la celda empieza por apóstrofo, como en el formateador canónico.
  for (const [payload, expected] of [
    ['=1+1', "'=1+1"],
    ['+SUM(1,2)', "'+SUM(1,2)"],
    ['@SUM(1,2)', "'@SUM(1,2)"],
    ['-SUM(A1:A2)', "'-SUM(A1:A2)"],
    ['\tTAB', "'\tTAB"],
    ['\r=1+1', "'\r=1+1"]
  ] as const) {
    assert.ok(byName.has(expected), `neutralizado: ${JSON.stringify(payload)}`);
    assert.equal(byName.has(payload), false, `sin neutralizar: ${JSON.stringify(payload)}`);
  }

  // Texto legítimo: intacto y CSV válido (coma, comillas, salto de línea, unicode).
  for (const name of ['Juan, Pérez', 'Caja "Principal"', 'línea uno\nlínea dos', 'José / Crédito / RD$']) {
    assert.ok(byName.has(name), `texto intacto: ${JSON.stringify(name)}`);
  }

  // Cifras: positivas, negativas, cero y decimales, sin apóstrofo.
  const resumen = (label: string) => rows.find((row) => row[0] === 'Resumen' && row[1] === label)!;
  assert.deepEqual(resumen('Cobrado confirmado').slice(2), ['DOP', '3', '1500.00', '2026-10-07']);
  assert.equal(resumen('Faltantes')[4], '-1000.50', 'un negativo real sigue siendo número');
  assert.equal(resumen('Sobrantes')[4], '0.00');
  assert.equal(resumen('Jornadas abiertas')[3], '0', 'cero no se vuelve vacío');
  assert.equal(resumen('Jornadas abiertas')[4], '', 'vacío sigue vacío');
  assert.equal(byName.get('Caja "Principal"')![4], '-25.10');
  assert.equal(byName.get('línea uno\nlínea dos')![4], '1.5');

  // Nulos: vacío, nunca «0» ni «null».
  const empty = rows.find((row) => row[0] === 'Método' && row[1] === '')!;
  assert.deepEqual(empty.slice(1, 5), ['', 'DOP', '', '']);

  // Encabezado y forma: seis columnas en cada fila.
  assert.deepEqual(rows[0], ['Tipo', 'Nombre', 'Moneda', 'Cantidad de pagos', 'Total', 'Fecha operativa']);
  assert.ok(rows.every((row) => row.length === 6), 'cada fila conserva sus seis columnas');
});
