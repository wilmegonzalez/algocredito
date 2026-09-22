import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCalendarPeriod,
  dateInTimeZone,
  InvalidDateValueError,
  isOverdueDate,
  normalizeIsoInstant,
  parseIsoDate
} from '../src/shared/date-time.js';

test('normalizes a zoned ISO payment instant without using local parsing', () => {
  assert.equal(
    normalizeIsoInstant('2026-10-24T23:30:00-04:00', 'paymentDate'),
    '2026-10-25T03:30:00.000Z'
  );
});

test('rejects empty, missing and ambiguous payment dates as validation errors', () => {
  for (const value of ['', undefined, null, '10/24/2026', '2026-10-24T10:30']) {
    assert.throws(
      () => normalizeIsoInstant(value, 'paymentDate'),
      (error) => error instanceof InvalidDateValueError && error.status === 400
    );
  }
});

test('uses the company timezone around midnight', () => {
  const instant = new Date('2026-10-25T02:30:00.000Z');
  assert.equal(dateInTimeZone(instant, 'America/Santo_Domingo'), '2026-10-24');
  assert.equal(dateInTimeZone(instant, 'Europe/Madrid'), '2026-10-25');
});

test('a due date becomes overdue only on the following operational day', () => {
  assert.equal(isOverdueDate('2026-10-25', 100, '2026-10-24'), false);
  assert.equal(isOverdueDate('2026-10-25', 100, '2026-10-25'), false);
  assert.equal(isOverdueDate('2026-10-25', 100, '2026-10-26'), true);
  assert.equal(isOverdueDate('2026-10-25', 0, '2026-10-26'), false);
});

test('validates leap years and impossible calendar dates', () => {
  assert.equal(parseIsoDate('2028-02-29'), '2028-02-29');
  assert.throws(() => parseIsoDate('2027-02-29'), InvalidDateValueError);
  assert.throws(() => parseIsoDate('2026-04-31'), InvalidDateValueError);
});

test('monthly schedules clamp to the last day instead of skipping a month', () => {
  assert.equal(addCalendarPeriod('2026-01-31', 'MONTHLY'), '2026-02-28');
  assert.equal(addCalendarPeriod('2028-01-31', 'MONTHLY'), '2028-02-29');
  assert.equal(addCalendarPeriod('2026-02-28', 'MONTHLY'), '2026-03-28');
});
