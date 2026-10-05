import { apiErrorMessage } from '../../../shared/utils/ui-error';

/**
 * Lenguaje de usuario para los fallos de passkeys.
 *
 * Los errores llegan de dos sitios: del API (sobre normalizado por el
 * interceptor, con `error.code`) y del navegador durante la ceremonia
 * (`NotAllowedError`, `InvalidStateError`… o el `code` de SimpleWebAuthn).
 * Ninguno de los dos se enseña tal cual: el usuario no necesita saber qué es
 * WebAuthn, UV o un challenge para entender qué pasó y qué puede hacer.
 */

/** El backend exige una confirmación de identidad reciente para esta acción. */
export const RECENT_AUTH_REQUIRED = 'PASSKEY_RECENT_AUTH_REQUIRED';

const API_MESSAGES: Record<string, string> = {
  PASSKEY_LIMIT_REACHED: 'Has alcanzado el máximo de 4 passkeys.',
  PASSKEY_ALREADY_REGISTERED: 'Esta passkey ya está registrada.',
  PASSKEY_VALIDATION_FAILED: 'No se pudo verificar tu identidad.',
  PASSKEY_NOT_FOUND: 'Esa passkey ya no existe. Actualizamos la lista.',
  PASSKEY_RECENT_AUTH_REQUIRED: 'Confirma tu identidad para continuar.',
  REAUTHENTICATION_FAILED: 'La contraseña o el código no son correctos.',
  // El backend no distingue (a propósito) contraseña errónea de TOTP inactivo.
  PASSKEY_STRONG_AUTH_REQUIRED: 'La contraseña o el código no son correctos. Si todavía no usas código TOTP, actívalo en «Autenticación multifactor».',
  MFA_NOT_ENABLED: 'Activa primero el código TOTP en «Autenticación multifactor» para agregar tu primera passkey.'
};

const BROWSER_MESSAGES: Record<string, string> = {
  ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED: 'Esta passkey ya está registrada.',
  InvalidStateError: 'Esta passkey ya está registrada.',
  NotSupportedError: 'Este dispositivo no puede crear una passkey compatible.',
  SecurityError: 'No se pudo usar la passkey desde esta dirección.'
};

/** Cancelar el diálogo del sistema no es un fallo: se vuelve al paso anterior. */
const CANCELLATIONS = new Set(['NotAllowedError', 'AbortError', 'ERROR_CEREMONY_ABORTED']);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

/** Código del API, si el error viene de una respuesta HTTP. */
export function passkeyApiCode(error: unknown): string | null {
  const code = record(record(error)?.['error'])?.['code'];
  return typeof code === 'string' ? code : null;
}

function browserCodes(error: unknown): string[] {
  const value = record(error);
  return [value?.['code'], value?.['name']].filter((item): item is string => typeof item === 'string');
}

/** El usuario cerró o dejó expirar el diálogo de su dispositivo. */
export function isPasskeyCancellation(error: unknown): boolean {
  return browserCodes(error).some((code) => CANCELLATIONS.has(code));
}

export function requiresRecentAuthentication(error: unknown): boolean {
  return passkeyApiCode(error) === RECENT_AUTH_REQUIRED;
}

export function passkeyErrorMessage(error: unknown, fallback: string): string {
  const apiCode = passkeyApiCode(error);
  if (apiCode && API_MESSAGES[apiCode]) return API_MESSAGES[apiCode];
  if (isPasskeyCancellation(error)) return 'No se completó la verificación con passkey.';
  const known = browserCodes(error).find((code) => BROWSER_MESSAGES[code]);
  if (known) return BROWSER_MESSAGES[known];
  // Mensajes del API ya normalizados (p. ej. PASSKEY_LAST_METHOD); nunca texto técnico.
  return apiErrorMessage(error, fallback);
}
