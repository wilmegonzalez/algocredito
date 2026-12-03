import assert from 'node:assert/strict';
import { test } from 'node:test';
import { integralStatementSchema, parseIntegralStatement } from '../src/modules/accounting/integral-bank-statement.rules.js';

const header = 'Identificador;Fecha;Moneda;Referencia;Salida;Entrada;Saldo';
const rows = [
  'X1;2026-11-01;DOP;"TRF; ""002""";;105.10;205.10',
  'X2;2026-11-02;DOP;COMISIÓN;5.01;;200.09'
];
const input = integralStatementSchema.parse({
  bankAccountId: '8c8a47b0-68a9-4bd8-926a-efa99f7666f2',
  from: '2026-11-01', to: '2026-11-30', opening: '100.00', closing: '200.09',
  delimiter: ';', columns: {
    transactionId: 'Identificador', date: 'Fecha', currency: 'Moneda', reference: 'Referencia',
    debit: 'Salida', credit: 'Entrada', balance: 'Saldo'
  },
  csv: '\uFEFF' + [header, ...rows, ''].join('\r\n')
});

test('R2.4-D mapea encabezados explícitos y conserva referencias, débitos, créditos y saldos', () => {
  assert.deepEqual(parseIntegralStatement(input), [
    { transactionId: 'X1', date: '2026-11-01', currency: 'DOP', reference: 'TRF; "002"', debit: '0.00', credit: '105.10', balance: '205.10' },
    { transactionId: 'X2', date: '2026-11-02', currency: 'DOP', reference: 'COMISIÓN', debit: '5.01', credit: '0.00', balance: '200.09' }
  ]);
});

test('R2.4-D rechaza saldos de control incorrectos y períodos inválidos', () => {
  assert.throws(() => parseIntegralStatement({ ...input, closing: '200.10' }), /CLOSING_BALANCE/);
  assert.throws(() => parseIntegralStatement({ ...input, opening: '99.00' }), /RUNNING_BALANCE/);
  assert.throws(() => parseIntegralStatement({ ...input, from: '2026-11-02' }), /STATEMENT_ROW/);
  assert.throws(() => parseIntegralStatement({ ...input, to: '2026-11-01' }), /STATEMENT_ROW/);
});

test('R2.4-D rechaza identificadores repetidos, columnas duplicadas, importes negativos y doble dirección', () => {
  for (const pattern of [rows[1].replace('X2', 'X1'), rows[1].replace(';5.01;;', ';5.01;1.00;'), rows[1].replace(';5.01;;', ';-5.01;;')]) {
    assert.throws(() => parseIntegralStatement({ ...input, csv: [header, rows[0], pattern].join('\n') }), /STATEMENT_ROW/);
  }
  assert.throws(() => parseIntegralStatement({ ...input, columns: { ...input.columns, credit: input.columns.debit } }), /STATEMENT_COLUMNS/);
});

test('R2.4-D verifica el cierre con enteros de precisión exacta y admite ausencia de saldo por fila', () => {
  const { balance: _ignored, ...columns } = input.columns;
  const csv = 'Identificador;Fecha;Moneda;Referencia;Salida;Entrada\nX1;2026-11-01;DOP;REF;;0.01';
  const result = parseIntegralStatement({ ...input, columns, csv, opening: '9999999999999998.98', closing: '9999999999999998.99' });
  assert.equal(result[0]?.balance, null);
});

test('R2.4-D no interpreta comillas ambiguas ni formatos monetarios locales implícitos', () => {
  assert.throws(() => parseIntegralStatement({ ...input, csv: input.csv.replace('COMISIÓN', '"COMISIÓN"x') }), /STATEMENT_QUOTE/);
  assert.throws(() => parseIntegralStatement({ ...input, csv: input.csv.replace('105.10', '105,10') }));
});
