import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateSessionPolicy, type SessionPolicy } from '../src/modules/schedules/session-policy.service.js';

const basePolicy: SessionPolicy = {
  timezone: 'UTC',
  maxSessionDurationMinutes: 360,
  preferredSessionDurationMinutes: 240,
  accessScheduleEnabled: true,
  accessStartTime: '08:00',
  accessEndTime: '18:00',
  accessDays: [1, 2, 3, 4, 5]
};

test('uses the user preference without exceeding the company maximum', () => {
  const evaluation = evaluateSessionPolicy(
    { ...basePolicy, accessScheduleEnabled: false },
    new Date('2026-07-27T10:00:00Z')
  );

  assert.equal(evaluation.allowed, true);
  assert.equal(evaluation.effectiveDurationMinutes, 240);
  assert.equal(evaluation.expiresInSeconds, 4 * 60 * 60);
});

test('never exceeds the company maximum even with an invalid stored preference', () => {
  const evaluation = evaluateSessionPolicy(
    {
      ...basePolicy,
      preferredSessionDurationMinutes: 480,
      accessScheduleEnabled: false
    },
    new Date('2026-07-27T10:00:00Z')
  );

  assert.equal(evaluation.allowed, true);
  assert.equal(evaluation.effectiveDurationMinutes, 360);
  assert.equal(evaluation.expiresInSeconds, 6 * 60 * 60);
});

test('clips a session at the company schedule closing time', () => {
  const evaluation = evaluateSessionPolicy(
    basePolicy,
    new Date('2026-07-27T16:00:00Z')
  );

  assert.equal(evaluation.allowed, true);
  assert.equal(evaluation.expiresInSeconds, 2 * 60 * 60);
  assert.equal(evaluation.expiresAt?.toISOString(), '2026-07-27T18:00:00.000Z');
});

test('blocks access outside the configured schedule', () => {
  const evaluation = evaluateSessionPolicy(
    basePolicy,
    new Date('2026-07-27T19:00:00Z')
  );

  assert.equal(evaluation.allowed, false);
  assert.equal(evaluation.expiresAt, null);
});

test('supports schedules that cross midnight', () => {
  const evaluation = evaluateSessionPolicy(
    {
      ...basePolicy,
      accessStartTime: '22:00',
      accessEndTime: '06:00',
      accessDays: [1]
    },
    new Date('2026-07-28T02:00:00Z')
  );

  assert.equal(evaluation.allowed, true);
  assert.equal(evaluation.expiresInSeconds, 4 * 60 * 60);
  assert.equal(evaluation.expiresAt?.toISOString(), '2026-07-28T06:00:00.000Z');
});

test('uses the company timezone instead of the device or server timezone', () => {
  const evaluation = evaluateSessionPolicy(
    {
      ...basePolicy,
      timezone: 'America/Santo_Domingo',
      accessStartTime: '08:00',
      accessEndTime: '10:00',
      accessDays: [1]
    },
    new Date('2026-07-27T13:00:00Z')
  );

  assert.equal(evaluation.allowed, true);
  assert.equal(evaluation.localTime, '09:00');
  assert.equal(evaluation.expiresInSeconds, 60 * 60);
});
