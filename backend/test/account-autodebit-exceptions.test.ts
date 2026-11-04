import assert from 'node:assert/strict';
import test from 'node:test';
import {
  exceptionListSchema, exceptionNoteSchema, explainFailure, nextStepOf, requiresAttention, situationOf
} from '../src/modules/accounts/account-autodebit-exceptions.rules.js';

test('excepciones: clasifica fallos técnicos, operativos y del cliente sin exponer SQL', () => {
  assert.equal(explainFailure('SUCCEEDED', null), null);
  assert.equal(explainFailure('NOTHING_DUE', null), null);
  assert.equal(explainFailure(null, null), null);
  assert.equal(explainFailure('INSUFFICIENT_FUNDS', null)!.failureClass, 'BUSINESS');
  assert.equal(explainFailure('LIMIT_EXCEEDED', 'Límite autorizado 50.00')!.transient, false);
  assert.equal(explainFailure('ACCOUNT_RESTRICTED', 'Cuenta SUSPENDED · NONE')!.failureClass, 'OPERATIONAL');
  assert.equal(explainFailure('ACCOUNTING_ERROR', null)!.failureClass, 'OPERATIONAL');
  // El worker guarda la primera palabra del mensaje de PostgreSQL (40P01 / 55P03 / NOWAIT).
  const deadlock = explainFailure('TECHNICAL_ERROR', 'deadlock')!;
  assert.deepEqual([deadlock.failureClass, deadlock.title, deadlock.transient],
    ['TECHNICAL', 'Conflicto entre procesos simultáneos', true]);
  for (const word of ['canceling', 'could', 'lock']) {
    assert.equal(explainFailure('TECHNICAL_ERROR', word)!.title, 'Préstamo o cuenta ocupados', word);
  }
  assert.equal(explainFailure('TECHNICAL_ERROR', 'TEST_INDUCED_FAILURE')!.title, 'Falla técnica del servicio');
  assert.equal(explainFailure('TECHNICAL_ERROR', null)!.title, 'Falla técnica del servicio');
  for (const outcome of ['TECHNICAL_ERROR', 'INSUFFICIENT_FUNDS', 'MANDATE_INACTIVE']) {
    const text = JSON.stringify(explainFailure(outcome, 'deadlock'));
    assert.doesNotMatch(text, /40P01|55P03|SQLSTATE|deadlock|canceling/i, outcome);
  }
});

test('excepciones: situación, acción permitida y atención requerida (nunca cobrar desde la bandeja)', () => {
  assert.deepEqual(['SCHEDULED', 'RETRY_PENDING', 'FAILED', 'SUCCEEDED', 'NOTHING_DUE', 'CANCELLED', 'REVERSED'].map(situationOf),
    ['PENDING', 'RESCHEDULED', 'FAILED', 'COMPLETED', 'COMPLETED', 'CLOSED', 'CLOSED']);
  const funds = explainFailure('INSUFFICIENT_FUNDS', null), limit = explainFailure('LIMIT_EXCEEDED', null);
  const step = (status: string, obligation: 'PAID' | 'PENDING' | 'UNKNOWN', failure = funds, hasOpenAlert = false) =>
    nextStepOf({ status, obligation, failure, nextAttemptAt: null, hasOpenAlert }).kind;
  assert.equal(step('SCHEDULED', 'PENDING', null), 'WAIT');
  assert.equal(step('RETRY_PENDING', 'PENDING'), 'WAIT');
  assert.match(nextStepOf({ status: 'RETRY_PENDING', obligation: 'PENDING', failure: limit, nextAttemptAt: null, hasOpenAlert: false }).message,
    /requiere revisión/);
  assert.equal(step('FAILED', 'PENDING'), 'COLLECT_MANUALLY');
  assert.equal(step('FAILED', 'UNKNOWN'), 'COLLECT_MANUALLY');
  assert.equal(step('FAILED', 'PAID'), 'CONFIRM_RESULT');
  assert.equal(step('SUCCEEDED', 'PAID', null), 'NONE');
  assert.equal(step('SUCCEEDED', 'PAID', null, true), 'CONFIRM_RESULT');
  assert.equal(step('REVERSED', 'PENDING', null), 'REVIEW');
  for (const status of ['SCHEDULED', 'RETRY_PENDING', 'FAILED', 'SUCCEEDED', 'REVERSED']) {
    assert.doesNotMatch(nextStepOf({ status, obligation: 'PENDING', failure: funds, nextAttemptAt: null, hasOpenAlert: false }).message,
      /reintentar ahora|marcar como cobrad/i);
  }
  assert.equal(requiresAttention({ status: 'FAILED', obligation: 'PENDING', hasOpenAlert: false }), true);
  assert.equal(requiresAttention({ status: 'FAILED', obligation: 'PAID', hasOpenAlert: false }), false);
  assert.equal(requiresAttention({ status: 'RETRY_PENDING', obligation: 'PENDING', hasOpenAlert: false }), false);
  assert.equal(requiresAttention({ status: 'RETRY_PENDING', obligation: 'PENDING', hasOpenAlert: true }), true);
});

test('excepciones: validación estricta de filtros y observaciones', () => {
  assert.deepEqual(exceptionListSchema.parse({}), { view: 'ATTENTION', page: 1, pageSize: 20 });
  assert.equal(exceptionListSchema.parse({ search: '   ' }).search, undefined);
  assert.throws(() => exceptionListSchema.parse({ pageSize: '500' }));
  assert.throws(() => exceptionListSchema.parse({ page: '1.5' }));
  assert.throws(() => exceptionListSchema.parse({ view: 'EVERYTHING' }));
  assert.throws(() => exceptionListSchema.parse({ branchId: 'abc' }));
  assert.throws(() => exceptionListSchema.parse({ from: '01/02/2026' }));
  assert.throws(() => exceptionListSchema.parse({ from: '2026-02-01', to: '2026-01-01' }), /período es inválido/);
  assert.throws(() => exceptionListSchema.parse({ status: 'SUCCEEDED', extra: 1 }));
  assert.throws(() => exceptionListSchema.parse({ search: 'x'.repeat(81) }));
  const key = '3f1d2c4b-5a6e-4f70-8a91-b2c3d4e5f607';
  assert.deepEqual(exceptionNoteSchema.parse({ note: '  Llamé al titular  ', idempotencyKey: key }), { note: 'Llamé al titular', idempotencyKey: key });
  assert.throws(() => exceptionNoteSchema.parse({ note: 'ok', idempotencyKey: key }), /al menos 3/);
  assert.throws(() => exceptionNoteSchema.parse({ note: 'x'.repeat(1001), idempotencyKey: key }));
  assert.throws(() => exceptionNoteSchema.parse({ note: 'Sin clave' }));
  assert.throws(() => exceptionNoteSchema.parse({ note: 'Con estado', idempotencyKey: key, status: 'SUCCEEDED' }));
});
