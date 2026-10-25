import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

function quantile(values: number[], q: number) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
}

/** Measurement only: this is not a financial operation or a capacity acceptance test. */
test('3C: MOV contention microbenchmark (not monetary throughput)', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async () => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const { formatBarrier } = await import('../src/modules/numbering/numbering.engine.js');
  const connectionString = process.env.ACCOUNTS_RUNTIME_DATABASE_URL ?? process.env.DATABASE_URL;
  const pool = new pg.Pool({ connectionString, max: 8 });
  try {
    for (const name of ['same-tenant', 'independent-tenants']) {
      const tenants = Array.from({ length: name === 'same-tenant' ? 1 : 16 }, () => randomUUID());
      const latency: number[] = [], locks: number[] = [], queue: number[] = [];
      let peak = 0;
      const before = (await pool.query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')).rows[0].deadlocks;
      const start = performance.now();
      await Promise.all(Array.from({ length: 80 }, async (_, i) => {
        const at = performance.now();
        const client = await pool.connect();
        queue.push(performance.now() - at);
        peak = Math.max(peak, pool.totalCount);
        try {
          await client.query('BEGIN');
          await client.query("SET LOCAL statement_timeout='5s'");
          const lockAt = performance.now();
          await formatBarrier(client, tenants[i % tenants.length]!, 'ACCOUNT_VOUCHER', true);
          locks.push(performance.now() - lockAt);
          // Synthetic 2ms critical section, never an actual deposit/payment/interest.
          await client.query('SELECT pg_sleep(0.002)');
          await client.query('ROLLBACK');
          latency.push(performance.now() - at);
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      }));
      const after = (await pool.query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()')).rows[0].deadlocks;
      console.log('MOV_MICROBENCH ' + JSON.stringify({
        workload: name, operations: 80, concurrency: 8, criticalSectionMs: 2,
        throughput: 80 / ((performance.now() - start) / 1000),
        p50Ms: quantile(latency, .5), p95Ms: quantile(latency, .95), p99Ms: quantile(latency, .99),
        acquireP95Ms: quantile(locks, .95), poolQueueP95Ms: quantile(queue, .95),
        peakConnections: peak, deadlocks: Number(after) - Number(before), errors: 0
      }));
      assert.equal(Number(after) - Number(before), 0);
      assert.equal(latency.length, 80);
    }
    if (process.env.ACCOUNTS_LOAD_50K === '1') {
      const bounded = new pg.Pool({ connectionString, max: 20, connectionTimeoutMillis: 2000 });
      try {
        const tenants = Array.from({ length: 500 }, () => randomUUID());
        const latency: number[] = [];
        const codes: Record<string, number> = {};
        let ok = 0, peak = 0;
        const begin = performance.now();
        await Promise.all(Array.from({ length: 50000 }, async (_, i) => {
          const at = performance.now();
          let client: pg.PoolClient | undefined;
          try {
            client = await bounded.connect();
            peak = Math.max(peak, bounded.totalCount);
            await client.query('BEGIN');
            await client.query("SET LOCAL statement_timeout='5s'");
            await formatBarrier(client, tenants[Math.floor(i / 100)]!, 'ACCOUNT_VOUCHER', true);
            await client.query('SELECT pg_sleep(0.002)');
            await client.query('ROLLBACK');
            ok++;
          } catch (error) {
            const code = (error as { code?: string }).code ?? 'POOL_ACQUISITION_FAILED';
            codes[code] = (codes[code] ?? 0) + 1;
            if (client) await client.query('ROLLBACK');
          } finally {
            client?.release();
            latency.push(performance.now() - at);
          }
        }));
        console.log('MOV_50K ' + JSON.stringify({
          companies: 500, requestsPerCompany: 100, requests: 50000, poolMax: 20,
          acquisitionTimeoutMs: 2000, syntheticCriticalSectionMs: 2, successful: ok, failures: codes,
          p50Ms: quantile(latency, .5), p95Ms: quantile(latency, .95), p99Ms: quantile(latency, .99),
          peakConnections: peak, successfulThroughput: ok / ((performance.now() - begin) / 1000)
        }));
        // PASS means every result was accounted for, not that the capacity target passed.
        assert.equal(ok + Object.values(codes).reduce((a, b) => a + b, 0), 50000);
      } finally {
        await bounded.end();
      }
    }
  } finally {
    await pool.end();
  }
});
