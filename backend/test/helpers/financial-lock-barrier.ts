import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient } from 'pg';

type Operation = { run: () => Promise<unknown>; afterLock: (sql: string, values: readonly unknown[]) => boolean };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

/** Real services/SQL, controlled overlap. Never injects financial results or bypasses a DB lock. */
export async function financialLockPair(pool: Pool, first: Operation, second: Operation) {
  const { repository } = await import('../../src/core/database/repository.js');
  const scope = new AsyncLocalStorage<'first' | 'second'>();
  const acquired = deferred(), release = deferred();
  let firstPid = 0, secondPid = 0, secondAcquired = false;
  const seen = new Set<string>();
  const saved = repository.withTenant;
  const original = saved.bind(repository);
  repository.withTenant = ((tenant, work, options) => original(tenant, async client => {
    const tag = scope.getStore();
    // Timed clients have a non-configurable query property. Proxy a derived object.
    const proxy = new Proxy(Object.create(client) as PoolClient, { get(target, key) {
      if (key === 'query') return async (...args: any[]) => {
        const pid = (client as PoolClient & { processID: number }).processID;
        if (tag === 'second') secondPid = pid;
        const result = await (client.query as any)(...args);
        const sql = typeof args[0] === 'string' ? args[0] : args[0]?.text ?? '';
        const values = args[1] ?? args[0]?.values ?? [];
        if (tag && !seen.has(tag) && (tag === 'first' ? first : second).afterLock(sql, values)) {
          seen.add(tag);
          if (tag === 'first') { firstPid = pid; acquired.resolve(); } else secondAcquired = true;
          await release.promise;
        }
        return result;
      };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(client) : value;
    } });
    return work(proxy);
  }, options)) as typeof repository.withTenant;
  const outcomes: Promise<PromiseSettledResult<unknown>>[] = [];
  const start = (tag: 'first' | 'second', operation: Operation) => {
    const result = scope.run(tag, operation.run).then(value => ({ status: 'fulfilled' as const, value }),
      reason => ({ status: 'rejected' as const, reason }));
    outcomes.push(result);
    return result;
  };
  try {
    const firstResult = start('first', first);
    await Promise.race([acquired.promise, firstResult.then(result => {
      throw Error(`First operation finished before lock barrier: ${JSON.stringify(result)}`);
    }), new Promise((_, reject) => {
      const timer = setTimeout(() => reject(Error('First lock barrier timeout')), 15000); timer.unref();
    })]);
    start('second', second);
    const deadline = Date.now() + 15000;
    while (!secondAcquired) {
      const blocked = secondPid && (await pool.query<{ blockers: number[] }>(
        'SELECT pg_blocking_pids($1) AS blockers', [secondPid])).rows[0]!.blockers.includes(firstPid);
      if (blocked) break;
      assert.ok(Date.now() < deadline, 'Second operation must acquire its real lock or wait for the first backend');
      await new Promise(done => setTimeout(done, 5));
    }
    release.resolve();
    return await Promise.all(outcomes);
  } finally {
    release.resolve();
    await Promise.all(outcomes);
    repository.withTenant = saved;
  }
}

export const movReservation = (sql: string, values: readonly unknown[]) =>
  /INSERT INTO commercial_numbering_issues/.test(sql) && values.includes('ACCOUNT_VOUCHER');
export const accountLock = (accountId: string) => (sql: string, values: readonly unknown[]) =>
  /FROM customer_accounts/.test(sql) && /FOR UPDATE/.test(sql)
  && (values.includes(accountId) || values.some(value => Array.isArray(value) && value.includes(accountId)));
