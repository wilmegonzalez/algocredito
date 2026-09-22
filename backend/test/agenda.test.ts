import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agendaQuerySchema,
  agendaTaskCreateSchema,
  agendaTaskRescheduleSchema
} from '../src/modules/operations/operations.schemas.js';
import {
  DEFAULT_TENANT_ROLES,
  PERMISSION_KEYS
} from '../src/core/security/permissions.js';
import { mobileCapabilitiesFor } from '../src/shared/mobile-capabilities.js';

test('agenda query keeps bounded server-side views', () => {
  const query = agendaQuerySchema.parse({
    view: 'WEEK', anchorDate: '2026-08-26', mine: 'true', limit: '150'
  });
  assert.equal(query.view, 'WEEK');
  assert.equal(query.mine, true);
  assert.equal(query.limit, 150);
  assert.throws(() => agendaQuerySchema.parse({ view: 'YEAR' }));
});

test('agenda task requires an ISO instant with timezone', () => {
  const valid = agendaTaskCreateSchema.parse({
    title: 'Visitar cliente',
    taskType: 'VISIT',
    priority: 'HIGH',
    scheduledFor: '2026-08-27T14:30:00-04:00'
  });
  assert.equal(valid.scheduledFor, '2026-08-27T18:30:00.000Z');
  assert.throws(() => agendaTaskRescheduleSchema.parse({ scheduledFor: '2026-08-27 14:30' }));
});

test('agenda permissions and mobile capability are role-aware', () => {
  assert.ok(PERMISSION_KEYS.includes('agenda.view'));
  const collector = DEFAULT_TENANT_ROLES.find((role) => role.code === 'COLLECTOR');
  assert.ok(collector?.permissions.includes('agenda.complete'));
  const capability = mobileCapabilitiesFor(['agenda.view'], null, false);
  assert.ok(capability.modules.includes('agenda'));
  assert.ok(!mobileCapabilitiesFor([], null, false).modules.includes('agenda'));
});
