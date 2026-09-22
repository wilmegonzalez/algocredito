import { config } from '../../core/config/environment.js';

const PERIOD_SECONDS = 30;

async function library() {
  return import('otpauth');
}

export async function generateTotpSecret(): Promise<string> {
  const OTPAuth = await library();
  return new OTPAuth.Secret({ size: 20 }).base32;
}

function normalizeLabel(value: string): string {
  return value.trim().replace(/[:\r\n]/g, ' ').slice(0, 160);
}

export async function totpUri(secret: string, label: string): Promise<string> {
  const OTPAuth = await library();
  const totp = new OTPAuth.TOTP({
    issuer: config.APP_DISPLAY_NAME,
    label: normalizeLabel(label),
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secret)
  });
  return totp.toString();
}

export async function validateTotp(
  secret: string,
  token: string,
  timestamp = Date.now()
): Promise<{ valid: boolean; counter: number | null }> {
  if (!/^\d{6}$/.test(token)) return { valid: false, counter: null };
  const OTPAuth = await library();
  const totp = new OTPAuth.TOTP({
    issuer: config.APP_DISPLAY_NAME,
    label: 'verification',
    algorithm: 'SHA1',
    digits: 6,
    period: PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secret)
  });
  const delta = totp.validate({
    token,
    timestamp,
    window: config.MFA_TOTP_WINDOW
  });
  if (delta === null) return { valid: false, counter: null };
  return {
    valid: true,
    counter: Math.floor(timestamp / 1000 / PERIOD_SECONDS) + delta
  };
}
