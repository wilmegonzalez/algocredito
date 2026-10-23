import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ALERT_KINDS, DEFINITIVE_OUTCOMES, RETRYABLE_OUTCOMES, TECHNICAL_OUTCOMES, alertCategory, alertKindFor, alertPriority,
  alertResolveSchema, isOverdue, recommendedAction
} from '../src/modules/accounts/account-autodebit-alerts.rules.js';
import { ATTEMPT_OUTCOMES, nextExecutionStatus } from '../src/modules/accounts/account-autodebit.rules.js';

/**
 * Cierre 2H-03 (172): reglas de las alertas de débitos automáticos. La base es la
 * autoridad (guarda 172); estas pruebas fijan que el espejo en TypeScript y el
 * barrido no se separen de ella, y que el barrido nunca forme parte del cobro.
 */
const migration = readFileSync(new URL('../../database/algocredito_upgrade_172_customer_accounts_autodebit_alerts.sql', import.meta.url), 'utf8');
const sqlList = (label: RegExp) => {
  const match = migration.match(label);
  assert.ok(match, String(label));
  return [...match[1]!.matchAll(/'([A-Z_]+)'/g)].map(item => item[1]!).sort();
};

test('2H-03: cada resultado de intento es exactamente esperado, reintentable o definitivo; la base usa las mismas listas', () => {
  const expected = ['SUCCEEDED', 'NOTHING_DUE', 'MANDATE_INACTIVE', 'MANDATE_EXPIRED', 'LOAN_NOT_PAYABLE'];
  for (const outcome of ATTEMPT_OUTCOMES) {
    const classes = [expected.includes(outcome), DEFINITIVE_OUTCOMES.includes(outcome), RETRYABLE_OUTCOMES.includes(outcome)];
    assert.equal(classes.filter(Boolean).length, 1, outcome);
  }
  // Coherente con el motor de 171: los definitivos fallan de una vez; los reintentables solo al agotar intentos.
  for (const outcome of DEFINITIVE_OUTCOMES) assert.equal(nextExecutionStatus(outcome, 1, 3), 'FAILED');
  for (const outcome of RETRYABLE_OUTCOMES) {
    assert.equal(nextExecutionStatus(outcome, 1, 3), 'RETRY_PENDING');
    assert.equal(nextExecutionStatus(outcome, 3, 3), 'FAILED');
  }
  assert.deepEqual(sqlList(/'FAILED_DEFINITIVE' AND x\.status = 'FAILED'\s+AND x\.last_outcome IN \(([^)]+)\)/),
    [...DEFINITIVE_OUTCOMES].sort());
  assert.deepEqual(sqlList(/'RETRIES_EXHAUSTED' AND x\.status = 'FAILED' AND x\.attempts = x\.max_attempts\s+AND x\.last_outcome IN \(([^)]+)\)/),
    [...RETRYABLE_OUTCOMES].sort());
  assert.deepEqual(sqlList(/'TECHNICAL_REPEATED' AND x\.status = 'RETRY_PENDING' AND x\.attempts >= 2\s+AND x\.last_outcome IN \(([^)]+)\)/),
    [...TECHNICAL_OUTCOMES].sort());
});

test('2H-03: qué ejecución produce qué alerta (y cuáles no son incidentes)', () => {
  const base = { attempts: 1, maxAttempts: 3 };
  assert.equal(alertKindFor({ ...base, status: 'SUCCEEDED', lastOutcome: 'SUCCEEDED' }), null);
  assert.equal(alertKindFor({ ...base, status: 'NOTHING_DUE', lastOutcome: 'NOTHING_DUE' }), null);
  assert.equal(alertKindFor({ ...base, status: 'CANCELLED', lastOutcome: 'MANDATE_INACTIVE' }), null);
  assert.equal(alertKindFor({ ...base, status: 'CANCELLED', lastOutcome: 'LOAN_NOT_PAYABLE' }), null);
  assert.equal(alertKindFor({ ...base, status: 'RETRY_PENDING', lastOutcome: 'INSUFFICIENT_FUNDS' }), null);
  assert.equal(alertKindFor({ ...base, status: 'FAILED', lastOutcome: 'LIMIT_EXCEEDED' }), 'FAILED_DEFINITIVE');
  assert.equal(alertKindFor({ attempts: 3, maxAttempts: 3, status: 'FAILED', lastOutcome: 'INSUFFICIENT_FUNDS' }), 'RETRIES_EXHAUSTED');
  // Un fallo técnico aislado se reintenta; dos seguidos piden intervención.
  assert.equal(alertKindFor({ ...base, status: 'RETRY_PENDING', lastOutcome: 'TECHNICAL_ERROR', recentOutcomes: ['TECHNICAL_ERROR'] }), null);
  assert.equal(alertKindFor({ attempts: 2, maxAttempts: 5, status: 'RETRY_PENDING', lastOutcome: 'TECHNICAL_ERROR',
    recentOutcomes: ['INSUFFICIENT_FUNDS', 'TECHNICAL_ERROR'] }), null);
  assert.equal(alertKindFor({ attempts: 3, maxAttempts: 5, status: 'RETRY_PENDING', lastOutcome: 'ACCOUNTING_ERROR',
    recentOutcomes: ['INSUFFICIENT_FUNDS', 'TECHNICAL_ERROR', 'ACCOUNTING_ERROR'] }), 'TECHNICAL_REPEATED');
});

test('2H-03: categoría, prioridad y acción recomendada', () => {
  assert.equal(alertCategory('RETRIES_EXHAUSTED', 'INSUFFICIENT_FUNDS'), 'BUSINESS');
  assert.equal(alertPriority('RETRIES_EXHAUSTED', 'INSUFFICIENT_FUNDS'), 'MEDIUM');
  assert.equal(alertCategory('RETRIES_EXHAUSTED', 'TECHNICAL_ERROR'), 'TECHNICAL');
  assert.equal(alertPriority('TECHNICAL_REPEATED', 'ACCOUNTING_ERROR'), 'HIGH');
  assert.equal(alertCategory('FAILED_DEFINITIVE', 'PRODUCT_DISABLED'), 'CONFIGURATION');
  assert.equal(alertPriority('OVERDUE_UNPROCESSED', null), 'CRITICAL');
  for (const kind of ALERT_KINDS) {
    for (const outcome of [...DEFINITIVE_OUTCOMES, ...RETRYABLE_OUTCOMES, null]) {
      assert.ok(recommendedAction(kind, outcome).length > 20, `${kind} ${outcome}`);
    }
  }
  assert.match(recommendedAction('OVERDUE_UNPROCESSED', null), /servicio de débitos automáticos/);
  assert.doesNotMatch(recommendedAction('RETRIES_EXHAUSTED', 'INSUFFICIENT_FUNDS'), /reintent/i,
    'la acción recomendada no ofrece reintentar ni cobrar desde la alerta');
  assert.throws(() => alertResolveSchema.parse({ version: 1, note: ' ' }), /3 caracteres/);
});

test('2H-03: margen de procesamiento solo dentro de la ventana', () => {
  const at = (time: string) => new Date(`2026-10-22T${time}:00Z`);
  const window = { windowStartToday: at('12:00'), windowEndToday: at('21:00'), marginMinutes: 60 };
  assert.equal(isOverdue({ ...window, now: at('13:30'), nextAttemptAt: at('12:15') }), true);
  assert.equal(isOverdue({ ...window, now: at('13:00'), nextAttemptAt: at('12:15') }), false);
  // Una obligación de la noche cuenta desde la apertura de la ventana.
  assert.equal(isOverdue({ ...window, now: at('12:59'), nextAttemptAt: at('02:00') }), false);
  assert.equal(isOverdue({ ...window, now: at('13:01'), nextAttemptAt: at('02:00') }), true);
  // Fuera de la ventana el cobro está en pausa por diseño.
  assert.equal(isOverdue({ ...window, now: at('22:00'), nextAttemptAt: at('12:00') }), false);
  assert.equal(isOverdue({ ...window, now: at('11:00'), nextAttemptAt: at('02:00') }), false);
});

test('2H-03: el barrido corre fuera del cobro, después de confirmar el schema, en el worker y en el monitor independiente', () => {
  const runner = readFileSync(new URL('../src/modules/accounts/account-autodebit-runner.service.ts', import.meta.url), 'utf8');
  const body = (name: string) => {
    const start = runner.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, name);
    const next = runner.indexOf('\nasync function ', start + 1);
    return runner.slice(start, next < 0 ? undefined : next);
  };
  // El motor de cobros (171) no conoce las alertas.
  for (const name of ['processNext', 'recordAttempt', 'plan', 'runTenant']) assert.doesNotMatch(body(name), /[Aa]lert/, name);
  const run = runner.slice(runner.indexOf('export async function runAutoDebits('), runner.indexOf('async function tenantClock('));
  assert.ok(run.indexOf('autoDebitSchemaState()') < run.indexOf('autoDebitAlertsSchemaState()'), 'primero la guarda de 171');
  assert.ok(run.indexOf("if (schema !== 'READY')") < run.indexOf('runAutoDebitAlertScan('));
  assert.ok(run.indexOf('runTenant(') < run.indexOf('runAutoDebitAlertScan('), 'al terminar la pasada de la empresa');
  const monitor = readFileSync(new URL('../src/modules/operations/alert-monitor.service.ts', import.meta.url), 'utf8');
  assert.match(monitor, /autoDebitAlertsSchemaState\(\)\) === 'READY'/);
  assert.match(monitor, /if \(autoDebitAlertsReady\) await runAutoDebitAlertScan\(tenant\.id\)/);
  const service = readFileSync(new URL('../src/modules/accounts/account-autodebit-alerts.service.ts', import.meta.url), 'utf8');
  assert.match(service, /ON CONFLICT \(tenant_id, execution_id, alert_kind\) DO NOTHING/);
  assert.doesNotMatch(service, /executeMandateDebit|registerPayment|postMovement|reserveFunds/, 'las alertas no cobran');
});
