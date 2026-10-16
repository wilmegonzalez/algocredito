import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { withReceiptNumber } from '../src/modules/payments/receipt-number.js';

function fixture(next = '1') {
  const calls: Array<{ sql: string; values?: unknown[] }> = [];
  const client = { query: async (sql: string, values?: unknown[]) => {
    calls.push({ sql, values });
    if (sql.includes('current_setting')) return { rows: [{ value: 'false' }] };
    if (sql.includes('MAX(substring')) return { rows: [{ max: (BigInt(next) - 1n).toString() }] };
    if (sql.includes('MAX(sequence_number')) return { rows: [{ max: null }] };
    return { rows: [] };
  } } as unknown as PoolClient;
  return { client, calls };
}
const at = new Date('2027-01-01T03:30:00Z');

test('serie numérica anual por empresa, incluye todas las sucursales y excluye históricos aleatorios', async () => {
  const { client, calls } = fixture();
  const saved = await withReceiptNumber(client, 'tenant-a', at, 'America/Santo_Domingo', '2026-12-31', async number => number);
  assert.equal(saved.receiptNumber, 'REC-2026-000001');
  assert.equal(saved.result, saved.receiptNumber);
  const sequence = calls.find(c => c.sql.includes('MAX('));
  assert.deepEqual(sequence?.values, ['tenant-a', '^REC-2026-([0-9]{6,9})$']);
  assert.ok(!calls.some(c => c.sql.includes('SELECT pg_advisory_xact_lock(')));
  assert.match(calls[0].sql, /operational_day_lock_149/);
  assert.deepEqual(calls[0].values, ['tenant-a', '2026-12-31']);
  assert.ok(calls.findIndex(c => c.sql.startsWith('SAVEPOINT')) > 0);
  assert.deepEqual(calls.filter(c => c.sql.includes('set_config')).at(-1)?.values, ['false']);
});

test('año local de emisión y crecimiento sin truncar', async () => {
  const saved = await withReceiptNumber(fixture('1000000').client, 'tenant-a', at, 'UTC', '2027-01-01', async () => true);
  assert.equal(saved.receiptNumber, 'REC-2027-1000000');
});

test('colisión de número revierte solo el INSERT y reintenta; errores ajenos no se reintentan', async () => {
  const { client, calls } = fixture();
  let attempts = 0;
  await withReceiptNumber(client, 'tenant-a', at, 'UTC', '2027-01-01', async () => {
    if (++attempts === 1) throw { code: '23505', constraint: 'payments_tenant_id_receipt_number_key' };
    return true;
  });
  assert.equal(attempts, 2);
  assert.equal(calls.filter(c => c.sql.startsWith('ROLLBACK TO')).length, 1);
  const other = Object.assign(new Error('otra restricción'), { code: '23505', constraint: 'other_key' });
  let otherAttempts = 0;
  await assert.rejects(withReceiptNumber(client, 'tenant-a', at, 'UTC', '2027-01-01', async () => {
    otherAttempts++; throw other;
  }), e => e === other);
  assert.equal(otherAttempts, 1);
});

test('agotamiento de serie y contención persistente fallan de forma explícita', async () => {
  await assert.rejects(withReceiptNumber(fixture('1000000000000000000').client, 'tenant-a', at, 'UTC', '2027-01-01', async () => true),
    { code: 'NUMBERING_EXHAUSTED', status: 409 });
  await assert.rejects(withReceiptNumber(fixture().client, 'tenant-a', at, 'UTC', '2027-01-01', async () => {
    throw { code: '23505', constraint: 'payments_tenant_id_receipt_number_key' };
  }), { code: 'NUMBERING_BUSY', status: 503 });
});
