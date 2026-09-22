import {
  isFormSubmissionBlocked,
  isPasswordSubmissionBlocked,
  isSessionPreferenceSubmissionBlocked,
  passwordConfirmationMatches
} from './profile-page.validators';

describe('profile page validators', () => {
  it('exige doce caracteres y confirmación idéntica', () => {
    expect(passwordConfirmationMatches({
      newPassword: '12345678901',
      confirmation: '12345678901'
    })).toBeFalse();
    expect(passwordConfirmationMatches({
      newPassword: 'Segura#2026A',
      confirmation: 'different-value'
    })).toBeFalse();
    expect(passwordConfirmationMatches({
      newPassword: 'Segura#2026A',
      confirmation: 'Segura#2026A'
    })).toBeTrue();
  });

  it('conserva las guardas de perfil y MFA', () => {
    expect(isFormSubmissionBlocked(false, false)).toBeFalse();
    expect(isFormSubmissionBlocked(true, false)).toBeTrue();
    expect(isFormSubmissionBlocked(false, true)).toBeTrue();
  });

  it('bloquea contraseña por formulario, confirmación o guardado activo', () => {
    const validPassword = {
      newPassword: 'Segura#2026A',
      confirmation: 'Segura#2026A'
    };

    expect(isPasswordSubmissionBlocked(false, validPassword, false))
      .toBeFalse();
    expect(isPasswordSubmissionBlocked(true, validPassword, false))
      .toBeTrue();
    expect(isPasswordSubmissionBlocked(false, {
      ...validPassword,
      confirmation: 'Segura#2026B'
    }, false)).toBeTrue();
    expect(isPasswordSubmissionBlocked(false, validPassword, true))
      .toBeTrue();
  });

  it('requiere un perfil cargado para guardar la preferencia', () => {
    expect(isSessionPreferenceSubmissionBlocked(false, false, true))
      .toBeFalse();
    expect(isSessionPreferenceSubmissionBlocked(false, false, false))
      .toBeTrue();
    expect(isSessionPreferenceSubmissionBlocked(true, false, true))
      .toBeTrue();
    expect(isSessionPreferenceSubmissionBlocked(false, true, true))
      .toBeTrue();
  });
});
