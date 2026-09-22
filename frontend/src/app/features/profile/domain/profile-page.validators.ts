import type { PasswordForm } from './profile-page.types';
import {
  DEFAULT_PASSWORD_POLICY,
  passwordMeetsPolicy,
  type PasswordPolicy
} from '../../../shared/security/password-policy';

export function passwordConfirmationMatches(
  form: Pick<PasswordForm, 'newPassword' | 'confirmation'>,
  policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY
): boolean {
  return passwordMeetsPolicy(form.newPassword, policy)
    && form.newPassword === form.confirmation;
}

export function isFormSubmissionBlocked(
  formInvalid: boolean | null,
  busy: boolean
): boolean {
  return formInvalid || busy;
}

export function isPasswordSubmissionBlocked(
  formInvalid: boolean | null,
  form: Pick<PasswordForm, 'newPassword' | 'confirmation'>,
  busy: boolean,
  policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY
): boolean {
  return formInvalid || !passwordConfirmationMatches(form, policy) || busy;
}

export function isSessionPreferenceSubmissionBlocked(
  formInvalid: boolean | null,
  busy: boolean,
  profileLoaded: boolean
): boolean {
  return formInvalid || busy || !profileLoaded;
}
