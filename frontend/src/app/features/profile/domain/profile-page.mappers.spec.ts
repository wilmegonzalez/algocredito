import type { AuthSession } from '../../auth/models/auth.models';
import {
  currentActiveSessions,
  passwordChangePayload,
  removeActiveSession,
  sessionWithEffectiveDuration
} from './profile-page.mappers';

describe('profile page mappers', () => {
  it('excluye la confirmación del payload de contraseña', () => {
    const form = {
      currentPassword: 'current-secret',
      newPassword: 'new-secret-123',
      confirmation: 'new-secret-123'
    };

    expect(passwordChangePayload(form)).toEqual({
      currentPassword: 'current-secret',
      newPassword: 'new-secret-123'
    });
    expect(Object.keys(passwordChangePayload(form))).toEqual([
      'currentPassword',
      'newPassword'
    ]);
  });

  it('proyecta la lista después de revocar una o todas las demás', () => {
    const current = buildSession({ id: 'current', isCurrent: true });
    const other = buildSession({ id: 'other', isCurrent: false });
    const sessions = [current, other];

    expect(removeActiveSession(sessions, other.id)).toEqual([current]);
    expect(currentActiveSessions(sessions)).toEqual([current]);
    expect(sessions).toEqual([current, other]);
  });

  it('limita la duración local sin mutar la sesión original', () => {
    const session = { sessionDurationMinutes: 480, marker: 'current' };

    expect(sessionWithEffectiveDuration(session, 240)).toEqual({
      sessionDurationMinutes: 240,
      marker: 'current'
    });
    expect(session.sessionDurationMinutes).toBe(480);
    expect(sessionWithEffectiveDuration(session, 600).sessionDurationMinutes)
      .toBe(480);
  });
});

function buildSession(overrides: Partial<AuthSession> = {}): AuthSession {
  return {
    id: 'session-1',
    issuedAt: '2026-07-30T14:00:00.000Z',
    expiresAt: '2026-07-30T18:00:00.000Z',
    lastSeenAt: '2026-07-30T15:00:00.000Z',
    isCurrent: false,
    ...overrides
  };
}
