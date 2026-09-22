import type { AuthSession } from '../../auth/models/auth.models';
import type {
  PasswordChangePayload,
  PasswordForm,
} from './profile-page.types';

export function passwordChangePayload(
  form: PasswordForm
): PasswordChangePayload {
  return {
    currentPassword: form.currentPassword,
    newPassword: form.newPassword
  };
}

export function removeActiveSession(
  sessions: readonly AuthSession[],
  sessionId: string
): AuthSession[] {
  return sessions.filter((session) => session.id !== sessionId);
}

export function currentActiveSessions(
  sessions: readonly AuthSession[]
): AuthSession[] {
  return sessions.filter((session) => session.isCurrent);
}

export function sessionWithEffectiveDuration<
  T extends { sessionDurationMinutes: number }
>(session: T, effectiveSessionDurationMinutes: number): T {
  return {
    ...session,
    sessionDurationMinutes: Math.min(
      session.sessionDurationMinutes,
      effectiveSessionDurationMinutes
    )
  };
}
