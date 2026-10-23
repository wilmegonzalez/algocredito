import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pool } from '../../src/core/database/database.js';
import { AUTODEBIT_EXECUTOR_ID } from '../../src/shared/system-actors.js';
import { runAutoDebits } from '../../src/modules/accounts/account-autodebit-runner.service.js';
import { processAutoDebits } from '../../src/modules/accounts/account-operation-worker.service.js';

// Invocado solo por deployment/tests/upgrade-170-171-customer-accounts-autodebit.test.sh,
// sobre un clúster desechable de loopback y nunca contra una base persistente.
// TRANSITION: el mismo proceso corre el código 2G sobre 170, la base se actualiza a
// 171 por el migrador oficial mientras el proceso sigue vivo, y el worker reanuda.
// RUNTIME: con 171 aplicada, el rol runtime real (no dueño) inicializa el worker.

const query = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await pool.query<T>(text, values)).rows;

/** Próximo xid a asignar: solo una transacción que escribe lo hace avanzar. */
const nextXid = async () => (await query<{ x: string }>('SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS x'))[0]!.x;
const executorRows = async () => query<{ is_active: boolean; username: string }>(
  'SELECT is_active, username FROM users WHERE id=$1', [AUTODEBIT_EXECUTOR_ID]);
const tables171 = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM unnest(ARRAY[
  'customer_account_autodebit_settings','customer_account_autodebit_mandates','customer_account_autodebit_executions',
  'customer_account_autodebit_attempts']) t WHERE to_regclass('public.'||t) IS NOT NULL`))[0]!.n;

function guardEnvironment() {
  assert.equal(process.env.AUTODEBIT_GUARD_DISPOSABLE, '1');
  assert.equal(new URL(process.env.DATABASE_URL!).hostname, '127.0.0.1');
}

function captureConsole(t: TestContext) {
  return {
    warn: t.mock.method(console, 'warn', () => undefined),
    info: t.mock.method(console, 'info', () => undefined),
    error: t.mock.method(console, 'error', () => undefined)
  };
}

test('171: el worker 2G no escribe sobre 170 y reanuda tras el upgrade oficial sin reiniciar', {
  skip: process.env.AUTODEBIT_GUARD_PHASE !== 'TRANSITION'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const migrateFunction = process.env.AUTODEBIT_GUARD_MIGRATE_FN!;
  assert.ok(migrateFunction);
  const logs = captureConsole(t);

  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 170);
  assert.equal(await tables171(), 0);
  const users = (await query<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n;
  const xid = await nextXid();

  // Varias pasadas, como el worker cada 5 minutos: ninguna escribe ni falla.
  const summaries = [];
  for (let pass = 0; pass < 3; pass += 1) summaries.push(await runAutoDebits());
  await processAutoDebits();
  assert.deepEqual(await executorRows(), [], 'el usuario técnico no se crea antes de 171');
  assert.equal(await nextXid(), xid, 'ninguna transacción con escrituras sobre 170');
  for (const summary of summaries) {
    assert.deepEqual(summary, { tenants: 0, planned: 0, attempted: 0, succeeded: 0, failed: 0, skipped: 'INCOMPATIBLE' });
  }
  assert.equal((await query<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n, users);
  assert.equal(await tables171(), 0);
  assert.equal(logs.error.mock.callCount(), 0, 'sin errores no controlados ni por empresa');
  assert.equal(logs.warn.mock.callCount(), 1, 'un solo aviso, no uno por pasada');
  assert.match(String(logs.warn.mock.calls[0]!.arguments[0]), /no tiene aplicado el schema requerido/);

  // La base se actualiza mientras el proceso sigue vivo; el preflight 171 encuentra libre el ID.
  execFileSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; migrate', 'migrate-171', migrateFunction],
    { stdio: 'inherit', env: process.env });
  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 171);

  const resumed = await runAutoDebits();
  assert.equal(resumed.skipped, undefined);
  assert.deepEqual(resumed, { tenants: 0, planned: 0, attempted: 0, succeeded: 0, failed: 0 });
  assert.deepEqual(await executorRows(), [{ is_active: false, username: 'svc-autodebito-171' }]);
  assert.equal(logs.error.mock.callCount(), 0);
  assert.equal(logs.warn.mock.callCount(), 1);
  assert.equal(logs.info.mock.callCount(), 1, 'un aviso al reanudar');
});

test('171: con 171 aplicada el runtime no dueño inicializa el worker sin errores', {
  skip: process.env.AUTODEBIT_GUARD_PHASE !== 'RUNTIME'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const logs = captureConsole(t);
  for (let pass = 0; pass < 2; pass += 1) {
    assert.deepEqual(await runAutoDebits(), { tenants: 0, planned: 0, attempted: 0, succeeded: 0, failed: 0 });
  }
  await processAutoDebits();
  assert.deepEqual(await executorRows(), [{ is_active: false, username: 'svc-autodebito-171' }]);
  assert.equal(logs.error.mock.callCount(), 0);
  assert.equal(logs.warn.mock.callCount(), 0);
});
