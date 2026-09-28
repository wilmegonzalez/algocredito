export type AlgoBackErrorKind = 'TRANSPORT' | 'HTTP' | 'CONTRACT' | 'INVALID_RESPONSE' | 'UNCERTAIN';

// Only documented/recognized codes can cross the logging boundary. A remote
// string that merely resembles a code could still contain a credential.
const REMOTE_CODES = new Set([
  'MONTO_NO_COINCIDE', 'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_KEY_REUSED',
  'UNAUTHORIZED', 'NOT_FOUND', 'VALIDATION_ERROR', 'RATE_LIMITED', 'API_W_DISABLED',
  'YA_SUSCRITO', 'RNC_EN_USO', 'PLAN_SOLO_CON_RNC', 'CLIENTE_NO_EXISTE'
]);
export function safeRemoteCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && REMOTE_CODES.has(value) ? value : fallback;
}

export class AlgoBackError extends Error {
  readonly status: number;
  constructor(
    readonly kind: AlgoBackErrorKind,
    readonly code: string,
    readonly httpStatus: number | null = null,
    readonly retryable = false,
    readonly uncertain = false,
    readonly retryAfterMs: number | null = null,
    readonly remoteMessage: string | null = null,
    readonly existingSubscriptionId: number | null = null
  ) {
    super(remoteMessage ?? 'No se pudo confirmar la operación de facturación.');
    this.name = 'AlgoBackError';
    this.status = kind === 'CONTRACT' ? 409
      : httpStatus === 400 || httpStatus === 402 || httpStatus === 409 ? httpStatus : 502;
  }
}

export function normalizeAlgoBackError(error: unknown): AlgoBackError {
  return error instanceof AlgoBackError ? error
    : new AlgoBackError('UNCERTAIN', 'ALGOBACK_UNCERTAIN', null, false, true);
}
