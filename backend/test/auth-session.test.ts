import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTH_SESSION_ID_PATTERN,
  classifyRefreshToken,
  createRefreshToken,
  parseRefreshToken,
  refreshTokenHash
} from '../src/modules/auth/auth-session.service.js';

test('accepts UUID v4 identifiers used by revocable JWT sessions', () => {
  assert.equal(
    AUTH_SESSION_ID_PATTERN.test('d9428888-122b-4a68-a7a1-472677b75e89'),
    true
  );
});

test('rejects malformed identifiers and non-v4 UUID values', () => {
  assert.equal(AUTH_SESSION_ID_PATTERN.test('not-a-session'), false);
  assert.equal(
    AUTH_SESSION_ID_PATTERN.test('d9428888-122b-3a68-a7a1-472677b75e89'),
    false
  );
});

test('creates opaque refresh tokens that identify only tenant and session', () => {
  const tenantId = 'c28e4bf0-9089-43ce-a593-335a3dd5d3fd';
  const sessionId = 'd9428888-122b-4a68-a7a1-472677b75e89';
  const token = createRefreshToken(tenantId, sessionId);
  assert.deepEqual(parseRefreshToken(token), { tenantId, sessionId });
  assert.equal(token.includes(refreshTokenHash(token)), false);
  assert.equal(parseRefreshToken(`${token}corrupt`), null);
});

test('marks a rotated old refresh token as reuse and the current token as valid', () => {
  const now = new Date('2026-07-25T12:00:00.000Z');
  const currentHash = 'a'.repeat(64);
  assert.equal(classifyRefreshToken({
    tokenHash: currentHash,
    expiresAt: '2026-07-25T13:00:00.000Z'
  }, currentHash, now), 'VALID');
  assert.equal(classifyRefreshToken({
    tokenHash: currentHash,
    usedAt: '2026-07-25T11:59:00.000Z',
    expiresAt: '2026-07-25T13:00:00.000Z'
  }, currentHash, now), 'REUSED');
  assert.equal(classifyRefreshToken({
    tokenHash: 'b'.repeat(64),
    expiresAt: '2026-07-25T13:00:00.000Z'
  }, currentHash, now), 'REUSED');
  assert.equal(classifyRefreshToken({
    tokenHash: currentHash,
    expiresAt: '2026-07-25T11:00:00.000Z'
  }, currentHash, now), 'EXPIRED');
});
