import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { seedCashTenant, fakeRequest, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

/*
 * Descarga de lotes de exportación contable: los textos que vienen de datos
 * (descripción del asiento, sucursal, nombre de cuenta) pasan por la
 * neutralización canónica de fórmulas; importes, fechas y códigos siguen
 * siendo los mismos valores, con las mismas filas.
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

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

test('PostgreSQL: exportación contable CSV sin fórmulas ejecutables', { skip: !enabled }, async (t) => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const journal = await import('../src/modules/accounting/accounting-journal.service.js');
  const accounting = await import('../src/modules/accounting/accounting.service.js');
  let f: CashFixture;
  const setup = await pool.connect();
  try {
    f = await seedCashTenant(setup, { label: 'Exportacion CSV' });
  } finally { setup.release(); }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, f.tenantId);
      await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[f.ownerId, f.officerId, f.cashierId]]);
    } finally { cleanup.release(); await pool.end(); }
  });
  const q = (sql: string, values: unknown[] = []) => withTenant(f.tenantId, (c) => c.query(sql, values));
  const req = (body: unknown = {}, key?: string, actor = f.ownerId, params: Record<string, string> = {}) => {
    const value = fakeRequest(f, actor, { role: 'OWNER', permissions: ['*'], body, params }) as Request;
    value.query = {} as Request['query'];
    value.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    return value;
  };
  const call = <T>(action: () => Promise<T>) => withBranch(f, action);
  const account = async (code: string) => (await q(
    'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2', [f.tenantId, code])).rows[0].id as string;
  const date = (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d
    FROM organizations WHERE id=$1`, [f.tenantId])).rows[0].d as string;
  const expense = await account('5300');
  const cash = await account('1101');

  // Asientos manuales reales (prepara el propietario, asienta el oficial).
  const descriptions = [
    '=1+1 asiento', '+SUM(1,2) asiento', '-SUM(1,2) asiento', '@SUM(1,2) asiento',
    'Sucursal, Norte con coma', 'Cuenta "Especial" con comillas', 'José / Crédito / RD$'
  ];
  const amounts = ['1500.00', '0.10', '25.50', '3.00', '7.25', '8.00', '9.99'];
  for (const [index, description] of descriptions.entries()) {
    const draft = await call(() => journal.createManualEntry(req({
      branchId: f.branchId, accountingDate: date, description,
      lines: [{ accountId: expense, debit: amounts[index] }, { accountId: cash, credit: amounts[index] }]
    }, randomUUID()))) as { id: string };
    await call(() => journal.postManualEntry(req({}, undefined, f.officerId, { manualEntryId: draft.id })));
  }
  // Nombres de sucursal y cuenta con TAB/CR iniciales (datos de negocio).
  await q('UPDATE branches SET name=$2 WHERE tenant_id=$1 AND id=$3', [f.tenantId, '\t=1+1 Principal', f.branchId]);
  await q('UPDATE accounting_chart_of_accounts SET name=$2 WHERE tenant_id=$1 AND id=$3',
    [f.tenantId, '\r@SUM(1,2) Caja', cash]);
  await q('UPDATE accounting_chart_of_accounts SET name=$2 WHERE tenant_id=$1 AND id=$3',
    [f.tenantId, 'Gasto, "general"\nmultilínea', expense]);

  const batch = await call(() => accounting.createExport(req({ format: 'CSV', from: date, to: date, currency: 'DOP' }))) as { id: string };
  const download = async () => (await call(() => accounting.downloadExport(
    req({}, undefined, f.ownerId, { batchId: batch.id })))) as { csv: string };

  await t.test('textos con fórmula quedan neutralizados en descripción, sucursal y cuenta', async () => {
    const rows = parseCsv((await download()).csv).slice(1);
    const cells = new Set(rows.flat());
    for (const payload of ['=1+1 asiento', '+SUM(1,2) asiento', '-SUM(1,2) asiento', '@SUM(1,2) asiento',
      '\t=1+1 Principal', '\r@SUM(1,2) Caja']) {
      assert.ok(cells.has(`'${payload}`), `neutralizado: ${JSON.stringify(payload)}`);
      assert.equal(cells.has(payload), false, `sin neutralizar: ${JSON.stringify(payload)}`);
    }
  });

  await t.test('mismas filas e importes; texto legítimo y CSV estándar intactos', async () => {
    const [header, ...rows] = parseCsv((await download()).csv);
    assert.deepEqual(header, ['fecha_operativa', 'sucursal', 'tipo_operacion', 'origen', 'referencia_origen',
      'moneda', 'monto_asiento', 'descripcion', 'cuenta_codigo', 'cuenta_nombre', 'direccion', 'monto_linea']);
    // Dos líneas por asiento y nada más: la población no cambia.
    const persisted = (await q(
      `SELECT count(*)::int AS n FROM accounting_journal_lines line
       JOIN accounting_journal_entries entry ON entry.tenant_id=line.tenant_id AND entry.id=line.entry_id
       WHERE entry.tenant_id=$1 AND entry.export_batch_id=$2`, [f.tenantId, batch.id])).rows[0].n;
    assert.equal(rows.length, persisted);
    assert.equal(rows.length, descriptions.length * 2);
    assert.ok(rows.every((row) => row.length === 12), 'doce columnas por fila');
    for (const row of rows) {
      assert.equal(row[0], date);
      assert.equal(row[5], 'DOP');
      assert.ok(['DEBIT', 'CREDIT'].includes(row[10]!));
      assert.equal(row[6], row[11], 'cada línea del asiento manual mueve el importe del asiento');
      assert.match(row[6]!, /^\d+\.\d{2}$/, 'importe como cifra, sin apóstrofo');
    }
    assert.deepEqual([...new Set(rows.map((row) => row[6]))].sort(), [...amounts].sort());
    const cells = new Set(rows.flat());
    for (const text of ['Sucursal, Norte con coma', 'Cuenta "Especial" con comillas', 'José / Crédito / RD$',
      'Gasto, "general"\nmultilínea', '5300', '1101']) {
      assert.ok(cells.has(text), `intacto: ${JSON.stringify(text)}`);
    }
  });
});
