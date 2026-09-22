import {
  createPassword,
  DEFAULT_PASSWORD_POLICY,
  passwordMeetsPolicy,
  passwordPattern
} from './password-policy';

describe('tenant password policy', () => {
  it('generates a password for the configured minimum without a fixed prefix', () => {
    const password = createPassword(new Uint32Array(20), {
      ...DEFAULT_PASSWORD_POLICY,
      minimumLength: 20
    });
    expect(password.length).toBe(20);
    expect(passwordMeetsPolicy(password, {
      ...DEFAULT_PASSWORD_POLICY,
      minimumLength: 20
    })).toBeTrue();
    expect(password.startsWith('Pf9!')).toBeFalse();
  });

  it('enforces only the requirements enabled by the tenant', () => {
    const policy = {
      minimumLength: 8,
      requireLowercase: false,
      requireUppercase: false,
      requireNumber: true,
      requireSpecial: true
    };
    expect(passwordMeetsPolicy('1234567!', policy)).toBeTrue();
    expect(passwordMeetsPolicy('abcdefgh', policy)).toBeFalse();
    expect(new RegExp(passwordPattern(policy)).test('1234567!')).toBeTrue();
  });
});

