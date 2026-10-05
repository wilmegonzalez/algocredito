import { config } from '../../core/config/environment.js';

export const PASSKEY_MAXIMUM = 4;
export const PASSKEY_ALGORITHM_IDS = [-7, -257];
export const PASSKEY_CHALLENGE_TTL_SECONDS = 300;
export const PASSKEY_RECENT_AUTH_SECONDS = 300;

// Trust comes exclusively from server configuration, never request headers.
export function webauthnConfiguration(origins = config.WEB_ORIGINS) {
  const urls = origins.map((origin) => new URL(origin));
  const rpID = urls[0]!.hostname;
  if (urls.some((url) => url.hostname !== rpID
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')))) {
    throw new Error('WebAuthn requiere orígenes HTTPS del mismo RP, o localhost explícito.');
  }
  return { rpID, origins: urls.map((url) => url.origin), rpName: 'AlgoCrédito' };
}

export function passkeyUserHandle(userId: string): string {
  return Buffer.from(userId.replaceAll('-', ''), 'hex').toString('base64url');
}

export class PasskeyError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}
export function invalidPasskey(): PasskeyError {
  return new PasskeyError(401, 'PASSKEY_VALIDATION_FAILED', 'No pudimos validar la passkey. Intenta nuevamente.');
}
