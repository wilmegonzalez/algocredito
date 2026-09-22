import type { PoolClient } from 'pg';
import { z } from 'zod';

export const DEFAULT_PASSWORD_POLICY = Object.freeze({
  minimumLength: 12,
  requireLowercase: true,
  requireUppercase: true,
  requireNumber: true,
  requireSpecial: true
});

export type PasswordPolicy = typeof DEFAULT_PASSWORD_POLICY;

export const passwordInputSchema = z.string().min(1).max(72).refine(
  (value) => Buffer.byteLength(value, 'utf8') <= 72,
  'La contraseña no puede superar 72 bytes.'
);

export function passwordPolicyMessage(
  value: string,
  policy: PasswordPolicy
): string | null {
  const missing: string[] = [];
  if (value.length < policy.minimumLength) {
    missing.push(`mínimo ${policy.minimumLength} caracteres`);
  }
  if (policy.requireLowercase && !/[a-z]/.test(value)) missing.push('una minúscula');
  if (policy.requireUppercase && !/[A-Z]/.test(value)) missing.push('una mayúscula');
  if (policy.requireNumber && !/[0-9]/.test(value)) missing.push('un número');
  if (policy.requireSpecial && !/[^A-Za-z0-9]/.test(value)) {
    missing.push('un carácter especial');
  }
  return missing.length
    ? `La contraseña debe contener ${missing.join(', ')}.`
    : null;
}

export function passwordWithPolicySchema(policy: PasswordPolicy) {
  return passwordInputSchema.superRefine((value, context) => {
    const message = passwordPolicyMessage(value, policy);
    if (message) context.addIssue({ code: z.ZodIssueCode.custom, message });
  });
}

export const defaultPasswordSchema = passwordWithPolicySchema(
  DEFAULT_PASSWORD_POLICY
);

export async function tenantPasswordPolicy(
  client: PoolClient,
  tenantId: string
): Promise<PasswordPolicy> {
  const result = await client.query<PasswordPolicy>(
    `SELECT password_min_length AS "minimumLength",
            password_require_lowercase AS "requireLowercase",
            password_require_uppercase AS "requireUppercase",
            password_require_number AS "requireNumber",
            password_require_special AS "requireSpecial"
       FROM organizations
      WHERE id = $1 AND is_active = true`,
    [tenantId]
  );
  if (!result.rowCount) throw new Error('No se encontró la política de contraseña.');
  return result.rows[0]!;
}
