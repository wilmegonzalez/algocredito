import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays, AUTODEBIT_SCHEMA_NOTICE_INTERVAL_MS, autoDebitSchemaNotice, classifyAutoDebitSchema, insideWindow,
  mandateCreateSchema, nextExecutionStatus, outcomeForError, scheduledFor, settingsSchema
} from '../src/modules/accounts/account-autodebit.rules.js';

const consent = { identityVerified: true, informed: true, method: 'SIGNED_FORM_ARCHIVED', reference: 'FORM-001',
  archiveLocation: 'Archivo sucursal principal, carpeta 4' };
const mandate = { loanId: '00000000-0000-4000-8000-000000000001', accountId: '00000000-0000-4000-8000-000000000002',
  startDate: '2026-10-21', idempotencyKey: '00000000-0000-4000-8000-000000000003', consent };

test('171: los fines de semana se cobran el lunes solo con NEXT_BUSINESS_DAY', () => {
  assert.equal(scheduledFor('2026-10-24', 'NEXT_BUSINESS_DAY'), '2026-10-26'); // sábado
  assert.equal(scheduledFor('2026-10-25', 'NEXT_BUSINESS_DAY'), '2026-10-26'); // domingo
  assert.equal(scheduledFor('2026-10-23', 'NEXT_BUSINESS_DAY'), '2026-10-23'); // viernes
  assert.equal(scheduledFor('2026-10-24', 'SAME_DAY'), '2026-10-24');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-03-01', -1), '2028-02-29');
});

test('171: la ventana es [inicio, fin) en hora local', () => {
  assert.equal(insideWindow('08:00:00', '08:00', '17:00'), true);
  assert.equal(insideWindow('16:59', '08:00', '17:00'), true);
  assert.equal(insideWindow('17:00', '08:00', '17:00'), false);
  assert.equal(insideWindow('07:59', '08:00', '17:00'), false);
});

test('171: reintentos limitados; lo que cambió el mandato o la obligación la cierra', () => {
  assert.equal(nextExecutionStatus('SUCCEEDED', 1, 3), 'SUCCEEDED');
  assert.equal(nextExecutionStatus('NOTHING_DUE', 1, 3), 'NOTHING_DUE');
  assert.equal(nextExecutionStatus('INSUFFICIENT_FUNDS', 1, 3), 'RETRY_PENDING');
  assert.equal(nextExecutionStatus('INSUFFICIENT_FUNDS', 3, 3), 'FAILED');
  assert.equal(nextExecutionStatus('TECHNICAL_ERROR', 2, 3), 'RETRY_PENDING');
  for (const outcome of ['MANDATE_INACTIVE', 'MANDATE_EXPIRED', 'LOAN_NOT_PAYABLE'] as const) {
    assert.equal(nextExecutionStatus(outcome, 1, 3), 'CANCELLED');
  }
  for (const outcome of ['LIMIT_EXCEEDED', 'ARREARS_EXCLUDED', 'PRODUCT_DISABLED'] as const) {
    assert.equal(nextExecutionStatus(outcome, 1, 3), 'FAILED');
  }
  assert.equal(outcomeForError('ACCOUNT_INSUFFICIENT_AVAILABLE'), 'INSUFFICIENT_FUNDS');
  assert.equal(outcomeForError('ACCOUNTING_PERIOD_CLOSED'), 'ACCOUNTING_ERROR');
  assert.equal(outcomeForError('ACCOUNT_AUTODEBIT_MANDATE_EXPIRED'), 'MANDATE_EXPIRED');
  assert.equal(outcomeForError(undefined), 'TECHNICAL_ERROR');
});

test('171: el consentimiento es explícito, informado y con evidencia verificable', () => {
  assert.equal(mandateCreateSchema.safeParse(mandate).success, true);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, consent: { ...consent, identityVerified: false } }).success, false);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, consent: { ...consent, informed: false } }).success, false);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, consent: { ...consent, archiveLocation: null } }).success, false);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, consent: { ...consent, method: 'SIGNED_FORM_DIGITIZED',
    archiveLocation: null } }).success, false, 'digitalizado sin documento del expediente');
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, endDate: '2026-10-20' }).success, false);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, maxAmount: '1000.001' }).success, false);
  assert.equal(mandateCreateSchema.safeParse({ ...mandate, extra: true }).success, false);
});

test('171: la configuración no admite reintentos ilimitados ni ventanas invertidas', () => {
  const base = { enabled: true, windowStart: '08:00', windowEnd: '17:00', retryIntervalMinutes: 60, maxAttempts: 3,
    weekendPolicy: 'NEXT_BUSINESS_DAY', includeOverdue: true, maxCatchUpDays: 3, mandateApprovalRequired: true, version: 0,
    reason: 'Política inicial' };
  assert.equal(settingsSchema.safeParse(base).success, true);
  assert.equal(settingsSchema.safeParse({ ...base, maxAttempts: 11 }).success, false);
  assert.equal(settingsSchema.safeParse({ ...base, retryIntervalMinutes: 5 }).success, false);
  assert.equal(settingsSchema.safeParse({ ...base, windowStart: '17:00', windowEnd: '08:00' }).success, false);
  assert.equal(settingsSchema.safeParse({ ...base, maxCatchUpDays: 31 }).success, false);
});

test('171: el worker solo escribe con el ledger y la estructura de 171 confirmados', () => {
  assert.equal(classifyAutoDebitSchema({ ledgerCovers: true, structurePresent: true }), 'READY');
  assert.equal(classifyAutoDebitSchema({ ledgerCovers: false, structurePresent: false }), 'INCOMPATIBLE');
  // Ledger y estructura en desacuerdo, o sin respuesta: ambiguo, no se escribe.
  assert.equal(classifyAutoDebitSchema({ ledgerCovers: true, structurePresent: false }), 'UNVERIFIED');
  assert.equal(classifyAutoDebitSchema({ ledgerCovers: false, structurePresent: true }), 'UNVERIFIED');
  assert.equal(classifyAutoDebitSchema(null), 'UNVERIFIED');
});

test('171: el aviso de schema no se repite en cada pasada', () => {
  const first = autoDebitSchemaNotice(null, 'INCOMPATIBLE', 0);
  assert.equal(first.log, 'warn');
  const again = autoDebitSchemaNotice(first.next, 'INCOMPATIBLE', 5 * 60_000);
  assert.equal(again.log, null);
  assert.equal(autoDebitSchemaNotice(again.next, 'INCOMPATIBLE', AUTODEBIT_SCHEMA_NOTICE_INTERVAL_MS).log, 'warn');
  assert.equal(autoDebitSchemaNotice(again.next, 'UNVERIFIED', 10 * 60_000).log, 'warn');
  const resumed = autoDebitSchemaNotice(again.next, 'READY', 15 * 60_000);
  assert.deepEqual(resumed, { log: 'info', next: null });
  assert.deepEqual(autoDebitSchemaNotice(null, 'READY', 0), { log: null, next: null });
});
