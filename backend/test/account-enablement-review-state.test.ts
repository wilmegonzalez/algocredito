import assert from 'node:assert/strict';
import test from 'node:test';
import {underPlatformReview} from '../src/modules/accounts/account-enablement.service.js';

test('una solicitud inicial enviada queda en revisión salvo que Admin pida cambios, la rechace o la cancele; la renovación sigue editable', () => {
  const enabled = {action: 'ENABLED'};
  for (const state of ['PENDING_REVIEW']) {
    assert.equal(underPlatformReview(enabled, state, null), true);
    assert.equal(underPlatformReview(enabled, state, 'IN_REVIEW'), true);
    assert.equal(underPlatformReview(enabled, state, 'APPROVED'), true, 'la proyección aprobada no es la concesión');
    for (const open of ['NEEDS_INFO', 'REJECTED', 'CANCELED']) assert.equal(underPlatformReview(enabled, state, open), false);
  }
  assert.equal(underPlatformReview({action: 'ENABLED', valid_until: '2026-10-31'}, 'PENDING_REVIEW', null, '2026-11-01'), false, 'una solicitud vencida no queda bloqueada');
  assert.equal(underPlatformReview({action: 'ENABLED', valid_until: '2026-11-01'}, 'PENDING_REVIEW', null, '2026-11-01'), true);
  for (const state of ['RENEWAL_REVIEW', 'GRANTED', 'LEGACY_TRANSITION', 'SUSPENDED', 'REVOKED', 'EXPIRED', 'NOT_REQUESTED', undefined])
    assert.equal(underPlatformReview(enabled, state, null), false);
  assert.equal(underPlatformReview({action: 'SUSPENDED'}, 'PENDING_REVIEW', null), false);
  assert.equal(underPlatformReview(null, 'PENDING_REVIEW', null), false);
});
