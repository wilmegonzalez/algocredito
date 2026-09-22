export type PasswordPolicy = {
  minimumLength: number;
  requireLowercase: boolean;
  requireUppercase: boolean;
  requireNumber: boolean;
  requireSpecial: boolean;
};

export const DEFAULT_PASSWORD_POLICY: PasswordPolicy = {
  minimumLength: 12,
  requireLowercase: true,
  requireUppercase: true,
  requireNumber: true,
  requireSpecial: true
};

const CHARACTERS = {
  lowercase: 'abcdefghijkmnopqrstuvwxyz',
  uppercase: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  number: '23456789',
  special: '!@#$%^&*_-+=?'
} as const;

export function createPassword(
  randomValues: ArrayLike<number>,
  policy: PasswordPolicy = DEFAULT_PASSWORD_POLICY
): string {
  const required = [
    policy.requireLowercase ? CHARACTERS.lowercase : '',
    policy.requireUppercase ? CHARACTERS.uppercase : '',
    policy.requireNumber ? CHARACTERS.number : '',
    policy.requireSpecial ? CHARACTERS.special : ''
  ].filter(Boolean);
  const pool = Object.values(CHARACTERS).join('');
  const length = Math.max(policy.minimumLength, required.length, 8);
  let cursor = 0;
  const random = () => randomValues.length
    ? Number(randomValues[cursor++ % randomValues.length])
    : cursor++;
  const pick = (characters: string) => characters[random() % characters.length]!;
  const password = required.map(pick);
  while (password.length < length) password.push(pick(pool));
  for (let index = password.length - 1; index > 0; index -= 1) {
    const other = random() % (index + 1);
    [password[index], password[other]] = [password[other]!, password[index]!];
  }
  return password.join('');
}

export function passwordPattern(policy: PasswordPolicy): string {
  return '^'
    + (policy.requireLowercase ? '(?=.*[a-z])' : '')
    + (policy.requireUppercase ? '(?=.*[A-Z])' : '')
    + (policy.requireNumber ? '(?=.*[0-9])' : '')
    + (policy.requireSpecial ? '(?=.*[^A-Za-z0-9])' : '')
    + `.{${policy.minimumLength},72}$`;
}

export function passwordPolicyLabel(policy: PasswordPolicy): string {
  const requirements = [
    policy.requireLowercase ? 'minúscula' : '',
    policy.requireUppercase ? 'mayúscula' : '',
    policy.requireNumber ? 'número' : '',
    policy.requireSpecial ? 'carácter especial' : ''
  ].filter(Boolean);
  return `Mínimo ${policy.minimumLength} caracteres${
    requirements.length ? `; incluye ${requirements.join(', ')}` : ''
  }.`;
}

export function passwordMeetsPolicy(value: string, policy: PasswordPolicy): boolean {
  return value.length >= policy.minimumLength
    && (!policy.requireLowercase || /[a-z]/.test(value))
    && (!policy.requireUppercase || /[A-Z]/.test(value))
    && (!policy.requireNumber || /[0-9]/.test(value))
    && (!policy.requireSpecial || /[^A-Za-z0-9]/.test(value));
}
