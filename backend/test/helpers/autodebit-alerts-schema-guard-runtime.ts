import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { execFileSync } from 'node:child_process';
import { pool } from '../../src/core/database/database.js';
import { runAutoDebits } from '../../src/modules/accounts/account-autodebit-runner.service.js';
import { autoDebitAlertsSchemaState, runAutoDebitAlertScan } from '../../src/modules/accounts/account-autodebit-alerts.service.js';

// Invocado solo por deployment/tests/upgrade-171-172-customer-accounts-autodebit-alerts.test.sh,
// sobre un clúster desechable de loopback y nunca contra una base persistente.
// TRANSITION: el código con alertas (172) corre sobre 171: los cobros siguen y no
// se toca ninguna tabla de alertas; el migrador oficial actualiza la misma base con
// el proceso vivo y el barrido empieza a funcionar sin reiniciar.
// RUNTIME: con 172 aplicada, el rol runtime real (no dueño) barre todas las empresas.

const query = async <T extends Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await pool.query<T>(text, values)).rows;
const alertTables = async () => (await query<{ n: number }>(`SELECT count(*)::int AS n FROM unnest(ARRAY[
  'customer_account_autodebit_alerts','customer_account_autodebit_alert_events']) t WHERE to_regclass('public.'||t) IS NOT NULL`))[0]!.n;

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

test('172: el código con alertas no toca alertas sobre 171 y empieza a barrer tras el upgrade oficial', {
  skip: process.env.AUTODEBIT_GUARD_PHASE !== 'TRANSITION'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const migrateFunction = process.env.AUTODEBIT_GUARD_MIGRATE_FN!;
  assert.ok(migrateFunction);
  const logs = captureConsole(t);
  const tenants = (await query<{ id: string }>('SELECT id FROM organizations WHERE is_active ORDER BY id')).map(row => row.id);
  assert.ok(tenants.length >= 2);

  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 171);
  assert.equal(await alertTables(), 0);
  assert.equal(await autoDebitAlertsSchemaState(), 'INCOMPATIBLE');
  // Los débitos automáticos de 171 siguen funcionando; el barrido de alertas no corre.
  for (let pass = 0; pass < 2; pass += 1) {
    const summary = await runAutoDebits();
    assert.equal(summary.skipped, undefined);
  }
  assert.equal(await alertTables(), 0);
  assert.equal(logs.error.mock.callCount(), 0, 'sin errores: el worker no intenta escribir alertas');

  execFileSync('bash', ['-c', 'set -Eeuo pipefail; source "$1"; migrate', 'migrate-172', migrateFunction],
    { stdio: 'inherit', env: process.env });
  assert.equal((await query<{ v: number }>('SELECT max(version)::int AS v FROM schema_migrations'))[0]!.v, 172);
  assert.equal(await autoDebitAlertsSchemaState(), 'READY');
  await runAutoDebits();
  for (const tenantId of tenants) {
    assert.deepEqual(await runAutoDebitAlertScan(tenantId), { raised: 0, reopened: 0, cleared: 0, superseded: 0 });
  }
  assert.equal(logs.error.mock.callCount(), 0);
});

test('172: con 172 aplicada el runtime no dueño barre las alertas sin errores', {
  skip: process.env.AUTODEBIT_GUARD_PHASE !== 'RUNTIME'
}, async t => {
  guardEnvironment();
  t.after(() => pool.end());
  const logs = captureConsole(t);
  assert.equal(await autoDebitAlertsSchemaState(), 'READY');
  await runAutoDebits();
  const tenants = (await query<{ id: string }>('SELECT id FROM organizations WHERE is_active ORDER BY id')).map(row => row.id);
  for (const tenantId of tenants) assert.ok(await runAutoDebitAlertScan(tenantId));
  assert.equal(logs.error.mock.callCount(), 0);
});
