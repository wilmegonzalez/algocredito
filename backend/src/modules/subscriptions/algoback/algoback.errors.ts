export type AlgoBackErrorKind = 'TRANSPORT' | 'HTTP' | 'CONTRACT' | 'INVALID_RESPONSE' | 'UNCERTAIN';

// Only documented/recognized codes can cross the logging boundary. A remote
// string that merely resembles a code could still contain a credential.
const REMOTE_CODES = new Set([
  'MONTO_NO_COINCIDE', 'IDEMPOTENCY_CONFLICT', 'IDEMPOTENCY_KEY_REUSED',
  'UNAUTHORIZED', 'NOT_FOUND', 'VALIDATION_ERROR', 'RATE_LIMITED', 'API_W_DISABLED',
  'COBRO_DECLINADO','PLATAFORMA','RESULTADO_DESCONOCIDO','COBRO_EN_CURSO','PAGO_SIN_ACTIVAR',
  'SIN_TARJETA','TARJETA_VENCIDA','PROPOSITO_INCORRECTO','RECURRENTE_DE_OTRAS_EMPRESAS','TARJETA_EN_USO',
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
    const messages:Record<string,string>={COBRO_DECLINADO:'El banco rechazó el cobro. Puedes elegir otra tarjeta e intentar nuevamente.',PLATAFORMA:'No se realizó el cobro por un problema temporal. Inténtalo más tarde.',RESULTADO_DESCONOCIDO:'Estamos comprobando el resultado del cobro. No repitas la contratación.',COBRO_EN_CURSO:'Hay un cobro en proceso. Consulta su estado antes de continuar.',PAGO_SIN_ACTIVAR:'El pago necesita confirmar la activación. No solicites otro cobro.',SIN_TARJETA:'Agrega una tarjeta antes de contratar.',TARJETA_VENCIDA:'Tu tarjeta está vencida. Selecciona otra tarjeta válida.'};
    super(remoteMessage ?? messages[code] ?? 'No se pudo confirmar la operación de facturación.');
    this.name = 'AlgoBackError';
    this.status = kind === 'CONTRACT' ? 409
      : httpStatus === 400 || httpStatus === 402 || httpStatus === 409 ? httpStatus : 502;
  }
}

export function normalizeAlgoBackError(error: unknown): AlgoBackError {
  return error instanceof AlgoBackError ? error
    : new AlgoBackError('UNCERTAIN', 'ALGOBACK_UNCERTAIN', null, false, true);
}
