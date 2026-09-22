import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalCenterQuerySchema } from '../src/modules/operations/operations.schemas.js';
import { mobileCapabilitiesFor } from '../src/shared/mobile-capabilities.js';

test('approval center query is typed and server paginated', () => {
  const query = approvalCenterQuerySchema.parse({
    kind: 'WORKOUT', page: '2', limit: '25'
  });
  assert.deepEqual(query, { kind: 'WORKOUT', page: 2, limit: 25 });
  assert.throws(() => approvalCenterQuerySchema.parse({ kind: 'UNKNOWN' }));
  assert.throws(() => approvalCenterQuerySchema.parse({ limit: '500' }));
});

test('approval capability requires a real domain approval permission', () => {
  for (const permission of [
    'clients.approve', 'loans.approve', 'workouts.approve',
    'cash.limits.approve-exception', 'payroll.approve'
  ]) {
    assert.ok(
      mobileCapabilitiesFor([permission], null, false).modules.includes('approvals'),
      permission
    );
  }
  assert.ok(!mobileCapabilitiesFor(['loans.view'], null, false).modules.includes('approvals'));
});
