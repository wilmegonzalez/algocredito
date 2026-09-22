import {
  createMfaForm,
  createPasswordForm,
  createSessionPreferenceForm
} from './profile-page.factories';

describe('profile page form factories', () => {
  it('crea los modelos iniciales sin compartir referencias', () => {
    expect(createPasswordForm()).toEqual({
      currentPassword: '',
      newPassword: '',
      confirmation: ''
    });
    expect(createMfaForm()).toEqual({ password: '', code: '' });
    expect(createSessionPreferenceForm()).toEqual({
      sessionDurationMinutes: 240
    });
  });

  it('hidrata perfil y preferencia con los valores recibidos', () => {
    expect(createSessionPreferenceForm(480)).toEqual({
      sessionDurationMinutes: 480
    });
  });
});
