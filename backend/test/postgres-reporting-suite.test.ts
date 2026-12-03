import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { SQL_REPORT_CODES } from '../src/modules/reports/report-catalog.js';
import {
  detailedReportData,
  detailedReportOptions
} from '../src/modules/reports/reports.repository.js';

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
      host: '/tmp',
      port: Number(databaseUrl.port || 5432),
      database: databaseUrl.pathname.slice(1),
      user: decodeURIComponent(databaseUrl.username),
      password: decodeURIComponent(databaseUrl.password)
    }
  : { connectionString };

test('PostgreSQL executes every paginated report under tenant RLS', {
  skip: !enabled
}, async () => {
  const pool = new Pool({ ...poolOptions, max: 1 });
  const client = await pool.connect();
  const tenantId = randomUUID();
  const userId = randomUUID();
  try {
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenantId]);
    for (const code of SQL_REPORT_CODES) {
      const result = await detailedReportData(client, tenantId, {
        from: '2026-08-01',
        to: '2026-08-22',
        productId: '',
        status: '',
        userId: '',
        clientId: '',
        branchId: '',
        search: '',
        operationalDate: '2026-08-22',
        assignedOnly: false,
        currentUserId: userId
      }, code, 1, 25);
      assert.equal(result.total, 0, code);
      assert.deepEqual(result.rows, [], code);
    }
    const options = await detailedReportOptions(client, tenantId);
    assert.deepEqual(options, {
      products: [], users: [], clients: [], branches: []
    });
  } finally {
    client.release();
    await pool.end();
  }
});
