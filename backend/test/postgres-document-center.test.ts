import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import {
  queryDocumentSources,
  type DocumentKind
} from '../src/modules/operations/document-center.service.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const connectionString = process.env.APP_TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://algocredito:algocredito_dev@localhost:5432/algocredito';
const databaseUrl = new URL(connectionString);
const { Pool } = pg;
const useLocalSocket = process.env.APP_TEST_USE_TCP !== '1'
  && ['localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname);
const poolOptions = useLocalSocket
  ? {
      host: '/tmp', port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

test('PostgreSQL: document center executes every canonical source under RLS', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 1 });
  const tenantId = randomUUID();
  const userId = randomUUID();
  const client = await pool.connect();
  await client.query('BEGIN');
  try {
    await client.query(
      `SELECT set_config('app.tenant_id',$1,true)`, [tenantId]
    );
    const kinds: DocumentKind[] = [
      'CLIENT_DOCUMENT', 'LOAN_CONTRACT', 'LOAN_DOCUMENT',
      'GUARANTEE_DOCUMENT', 'PAYMENT_RECEIPT',
      'EMPLOYEE_DOCUMENT', 'PAYSLIP'
    ];
    const result = await queryDocumentSources(client, kinds, {
      tenantId, branchId: null, allowedBranchIds: [], userId,
      assignedOnly: false, q: '', status: '', fetchLimit: 10,
      canSignContracts: true,
      // Vencido se deriva de esta fecha; sin ella las consultas de contratos
      // y documentos de respaldo no se pueden ni preparar.
      operationalDate: '2026-08-26'
    }, 1, 10);
    assert.deepEqual(result.items, []);
    assert.equal(result.pagination.total, 0);
    assert.equal(result.availableKinds.length, 7);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
