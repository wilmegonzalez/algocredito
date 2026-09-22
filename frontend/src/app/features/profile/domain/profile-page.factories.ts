import type {
  MfaForm,
  PasswordForm,
  SessionPreferenceForm
} from './profile-page.types';

const DEFAULT_SESSION_DURATION_MINUTES = 240;

export function createPasswordForm(): PasswordForm {
  return { currentPassword: '', newPassword: '', confirmation: '' };
}

export function createMfaForm(): MfaForm {
  return { password: '', code: '' };
}

export function createSessionPreferenceForm(
  sessionDurationMinutes = DEFAULT_SESSION_DURATION_MINUTES
): SessionPreferenceForm {
  return { sessionDurationMinutes };
}
