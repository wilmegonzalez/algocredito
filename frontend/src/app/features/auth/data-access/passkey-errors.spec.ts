import {
  isPasskeyCancellation, passkeyErrorMessage, requiresRecentAuthentication
} from './passkey-errors';

describe('passkey errors', () => {
  const api = (code: string, message = 'mensaje del servidor') => ({ error: { code, message } });

  it('translates known API codes to user language', () => {
    expect(passkeyErrorMessage(api('PASSKEY_LIMIT_REACHED'), 'x')).toBe('Has alcanzado el máximo de 4 passkeys.');
    expect(passkeyErrorMessage(api('PASSKEY_ALREADY_REGISTERED'), 'x')).toBe('Esta passkey ya está registrada.');
    expect(passkeyErrorMessage(api('PASSKEY_VALIDATION_FAILED'), 'x')).toBe('No se pudo verificar tu identidad.');
    expect(passkeyErrorMessage(api('REAUTHENTICATION_FAILED'), 'x')).toBe('La contraseña o el código no son correctos.');
    expect(passkeyErrorMessage(api('PASSKEY_STRONG_AUTH_REQUIRED'), 'x')).toContain('La contraseña o el código no son correctos.');
  });

  it('treats the system dialog cancellation as a cancellation, not a technical failure', () => {
    const cancelled = { name: 'NotAllowedError', message: 'The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/' };
    expect(isPasskeyCancellation(cancelled)).toBeTrue();
    expect(passkeyErrorMessage(cancelled, 'x')).toBe('No se completó la verificación con passkey.');
    expect(isPasskeyCancellation({ code: 'ERROR_CEREMONY_ABORTED' })).toBeTrue();
  });

  it('recognises a credential that is already registered on the authenticator', () => {
    expect(passkeyErrorMessage({ name: 'InvalidStateError', code: 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' }, 'x'))
      .toBe('Esta passkey ya está registrada.');
  });

  it('detects the recent-authentication requirement from the backend', () => {
    expect(requiresRecentAuthentication(api('PASSKEY_RECENT_AUTH_REQUIRED'))).toBeTrue();
    expect(requiresRecentAuthentication(api('PASSKEY_LIMIT_REACHED'))).toBeFalse();
  });

  it('keeps normalized server messages and never leaks technical browser text', () => {
    expect(passkeyErrorMessage(api('PASSKEY_LAST_METHOD', 'Conserva una passkey o activa contraseña y TOTP.'), 'x'))
      .toBe('Conserva una passkey o activa contraseña y TOTP.');
    expect(passkeyErrorMessage(new TypeError('Cannot read properties of undefined'), 'Intenta nuevamente.'))
      .toBe('Intenta nuevamente.');
  });
});
