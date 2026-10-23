import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pool } from '../../src/core/database/database.js';
import { interestSchemaState, runInterest } from '../../src/modules/accounts/account-interest-runner.service.js';
import { processSavingsInterest } from '../../src/modules/accounts/account-operation-worker.service.js';

// Invocado solo por deployment/tests/upgrade-172-173-customer-accounts-savings-interest.test.sh,
// sobre un clúster desechable de loopback y nunca contra una base persistente.
// TRANSITION: el código de intereses (173) corre sobre 172 y no escribe nada —ni la
// identidad del ejecutor—; el migrador oficial actualiza la misma base con el proceso
// vivo y el worker empieza a funcionar sin reiniciar.
// RUNTIME: con 173 aplicada, el rol runtime real (no dueño) inicializa el worker.

const EXECUTOR = 'a1730000-0000-4000-8000-000000000173';
const query = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await pool.query<T>(text, values)).rows;
const tables173 = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM unnest(ARRAY[
  'account_product_interest_terms','customer_account_interest_accruals','customer_account_interest_postings',
  'customer_account_interest_reversals','customer_account_interest_vouchers','customer_account_interest_runs'])
  t WHERE to_regclass('public.'||t) IS NOT NULL`))[0]!.n;
const executorRows = async () => query<{ is_active: boolean; username: string }>(
  'SELECT is_active, username FROM users WHERE id=$1', [EXECUTOR]);
/** Próximo xid a asignar: solo una transacción que escribe lo hace avanzar. */
const nextXid = async () => (await query<{ x: string }>('SELECT pg_snapshot_xmax(pg_current_snapshot())::text AS x'))[0]!.x;

function guardEnvironment() {
  assert.equal(process.env.INTEREST_GUARD_DISPOSABLE, '1');
  assert.equal(new URL(process.env.DATABASE_URL!).hostname, '127.0.0.1');
}
function captureConsole(t: TestContext) {
  return {
    warn: t.mock.method(console, 'warn', () => undefined),
    info: t.mock.method(console, 'info', () => undefined),
    error: t.mock.method(console, 'error', () => undefined)
  };
}

test('173: el worker de intereses no escribe sobre 172 y empieza tras el upgrade oficial sin reiniciar', {
  skip: process.env.INTEREST_GUARD_PHASE !== 'TRANSITION'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const migrateFunction = process.env.INTEREST_GUARD_MIGRATE_FN!;
  assert.ok(migrateFunction);
  const logs = captureConsole(t);

  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 172);
  assert.equal(await tables173(), 0);
  assert.equal(await interestSchemaState(), 'INCOMPATIBLE');
  const users = (await query<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n;
  const xid = await nextXid();

  // Varias pasadas, como el worker cada 30 minutos: ninguna escribe ni falla.
  const summaries = [];
  for (let pass = 0; pass < 3; pass += 1) summaries.push(await runInterest());
  await processSavingsInterest();
  assert.deepEqual(await executorRows(), [], 'el usuario técnico no se crea antes de 173');
  assert.equal(await nextXid(), xid, 'ninguna transacción con escrituras sobre 172');
  for (const summary of summaries) {
    assert.deepEqual(summary, { tenants: 0, accounts: 0, accruals: 0, postings: 0, blocked: 0, skipped: 'INCOMPATIBLE' });
  }
  assert.equal((await query<{ n: number }>('SELECT count(*)::int AS n FROM users'))[0]!.n, users);
  assert.equal(await tables173(), 0);
  assert.equal(logs.error.mock.callCount(), 0, 'sin errores no controlados ni por empresa');
  assert.equal(logs.warn.mock.callCount(), 1, 'un solo aviso, no uno por pasada');
  assert.match(String(logs.warn.mock.calls[0]!.arguments[0]), /no tiene aplicado el schema requerido/);

  // La base se actualiza mientras el proceso sigue vivo; el preflight 173 encuentra libre el ID.
  execFileSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; migrate', 'migrate-173', migrateFunction],
    { stdio: 'inherit', env: process.env });
  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 173);

  const resumed = await runInterest();
  assert.equal(resumed.skipped, undefined);
  assert.deepEqual(resumed, { tenants: 0, accounts: 0, accruals: 0, postings: 0, blocked: 0 });
  assert.deepEqual(await executorRows(), [{ is_active: false, username: 'svc-intereses-173' }]);
  assert.equal(logs.error.mock.callCount(), 0);
  assert.equal(logs.warn.mock.callCount(), 1);
  assert.equal(logs.info.mock.callCount(), 1, 'un aviso al reanudar');
});

test('173: con 173 aplicada el runtime no dueño inicializa el worker de intereses sin errores', {
  skip: process.env.INTEREST_GUARD_PHASE !== 'RUNTIME'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const logs = captureConsole(t);
  for (let pass = 0; pass < 2; pass += 1) {
    assert.deepEqual(await runInterest(), { tenants: 0, accounts: 0, accruals: 0, postings: 0, blocked: 0 });
  }
  await processSavingsInterest();
  assert.deepEqual(await executorRows(), [{ is_active: false, username: 'svc-intereses-173' }]);
  assert.equal(logs.error.mock.callCount(), 0);
  assert.equal(logs.warn.mock.callCount(), 0);
});
