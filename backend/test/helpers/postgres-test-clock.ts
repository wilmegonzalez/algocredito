import type { TestContext } from 'node:test';
import pg from 'pg';

/** Test-only clock: JS and explicit PostgreSQL clock expressions agree.
 * Column defaults/triggers remain untouched; never installs a database function.
 * Each test runs in a disposable cluster and mock restores at test completion.
 */
export function postgresTestClock(t: TestContext, instant: string) {
  if (process.env.APP_TEST_DISPOSABLE_DATABASE !== '1') {
    throw new Error('Controlled PostgreSQL clock requires a disposable database.');
  }
  const valid = (iso: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(iso) && Number.isFinite(Date.parse(iso));
  if (!valid(instant)) throw new Error('Invalid controlled test instant.');
  let current = instant;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(current) });
  const original = pg.Client.prototype.query;
  t.mock.method(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
    const timestamp = `TIMESTAMPTZ '${current}'`;
    const replace = (text: string) => text.replace(/\bCURRENT_TIMESTAMP\b/g, timestamp);
    if (typeof args[0] === 'string') args[0] = replace(args[0]);
    else if (args[0] && typeof args[0] === 'object' && 'text' in args[0] && typeof args[0].text === 'string') {
      args[0] = { ...args[0], text: replace(args[0].text) };
    }
    return Reflect.apply(original, this, args);
  });
  return {
    set(iso: string) {
      if (!valid(iso)) {
        throw new Error('Invalid controlled test instant.');
      }
      current = iso;
      t.mock.timers.setTime(Date.parse(iso));
    }
  };
}
