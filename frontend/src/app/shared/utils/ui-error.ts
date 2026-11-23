import { HttpErrorResponse } from '@angular/common/http';
import { ERROR_CATALOG, detailItems, requiredPermissions, type ErrorAction } from './error-catalog';

type ApiErrorBody = {
  code?: string;
  message?: string;
  details?: unknown;
  requestId?: string;
  errors?: Record<string, string[] | undefined>;
  globalErrors?: string[];
  [key: string]: unknown;
};

/*
 * Los mensajes por código viven en el catálogo compartido; aquí solo se
 * consultan. Así el toast, el bloque de error y el texto en línea dicen lo
 * mismo para el mismo código.
 */
const CODE_MESSAGES: Record<string, string> = Object.fromEntries(
  Object.entries(ERROR_CATALOG).map(([code, entry]) => [code, entry.message])
);

const TECHNICAL_TEXT = /\b(?:sqlstate|constraint|foreign key|duplicate key|relation|column|table|jwt|tenantid|companyid|undefined|null|invalid time value|stack trace|syntax error|query|postgres|select|insert|update|delete from|unrecognized keys?)\b|(?:\n\s*at\s)|(?:\/src\/)|(?:node_modules)/i;

/**
 * Extrae el mensaje ya normalizado por el interceptor HTTP sin asumir la
 * forma del valor capturado. También acepta errores planos usados por pruebas
 * y clientes internos antiguos.
 */
export function apiErrorMessage(error: unknown, fallback: string): string {
  const envelope = objectRecord(error);
  const body = objectRecord(envelope?.['error']);
  const message = body?.['message'];
  if (typeof message !== 'string') return fallback;
  /*
   * Las pantallas guardan el error como texto. Para que un bloque de error
   * pueda recuperar después el código, los pendientes y la acción, se
   * recuerda la presentación completa por su texto durante un rato.
   */
  if (body?.['code']) remember(message, buildPresentation(body as ApiErrorBody, message));
  return message;
}

const RECENT_PRESENTATIONS = new Map<string, ApiErrorPresentation>();
function remember(message: string, presentation: ApiErrorPresentation): void {
  RECENT_PRESENTATIONS.delete(message);
  RECENT_PRESENTATIONS.set(message, presentation);
  if (RECENT_PRESENTATIONS.size > 30) {
    const oldest = RECENT_PRESENTATIONS.keys().next().value;
    if (oldest !== undefined) RECENT_PRESENTATIONS.delete(oldest);
  }
}

/** La presentación completa de un mensaje que salió de `apiErrorMessage`. */
export function presentationForMessage(message: string): ApiErrorPresentation | null {
  return RECENT_PRESENTATIONS.get(message) ?? null;
}

export function presentHttpError(error: unknown): HttpErrorResponse | unknown {
  if (!(error instanceof HttpErrorResponse)) return error;
  const body = normalizeBody(error.error);
  const reference = body.requestId || error.headers?.get('x-request-id') || '';
  const retrySeconds = Number(error.headers?.get('Retry-After'));
  const message = error.status === 429 && Number.isFinite(retrySeconds) && retrySeconds > 0
    ? `Demasiados intentos. Inténtalo nuevamente en ${Math.ceil(retrySeconds)} segundos.`
    : friendlyMessage(error.status, body, reference);
  return new HttpErrorResponse({
    error: { ...body, message, requestId: reference || body.requestId },
    headers: error.headers,
    status: error.status,
    statusText: error.statusText,
    url: error.url ?? undefined
  });
}

export function friendlyMessage(
  status: number,
  body: ApiErrorBody,
  reference = ''
): string {
  // Sin respuesta del servidor: la red, no la petición.
  if (status === 0) {
    // Una escritura sin respuesta ya llega marcada por el interceptor: no se
    // sabe si se procesó, y ese mensaje manda sobre el de conexión.
    if (body.code === 'OPERATION_UNCERTAIN' && CODE_MESSAGES[body.code]) return CODE_MESSAGES[body.code];
    return 'No pudimos comunicarnos con el servidor. Revisa tu conexión.';
  }

  const validationMessage = firstValidationMessage(body);
  if (validationMessage) return validationMessage;

  const serverText = typeof body.message === 'string' ? body.message.trim() : '';
  if (body.code && ERROR_CATALOG[body.code]?.useServerMessage
      && serverText && !TECHNICAL_TEXT.test(serverText)) {
    return serverText;
  }

  if (body.code && CODE_MESSAGES[body.code]) {
    // Con pendientes concretos, el mensaje los enumera: «hay pendientes»
    // obliga a buscarlos; «1 entrega sin confirmar» dice qué hacer.
    const items = detailItems(body.details);
    return items.length
      ? `${CODE_MESSAGES[body.code]} Existen: ${items.join('; ')}.`
      : CODE_MESSAGES[body.code];
  }

  const original = typeof body.message === 'string' ? body.message.trim() : '';

  /*
    Un 5xx **con código propio** es un error controlado: lo compuso el
    backend a propósito y su mensaje es justo lo que hay que leer. Ocurre
    cuando falla una dependencia externa, como el servidor de correo de la
    empresa: sin esto, "el servidor rechazó las credenciales" se convertía
    en "ocurrió un error inesperado" y nadie podía arreglar su
    configuración. Los 5xx sin código siguen enmascarados, porque esos sí
    son fallos internos.
  */
  const isControlled = Boolean(body.code) && Boolean(original)
    && !TECHNICAL_TEXT.test(original);
  if (isControlled) return original;

  if (status >= 500 || TECHNICAL_TEXT.test(original)) {
    return unexpectedMessage(reference);
  }
  if (original) return original;

  if (status === 400) return 'Revisa los datos ingresados e intenta nuevamente.';
  if (status === 401) return 'Tu sesión venció. Inicia sesión nuevamente.';
  if (status === 403) return 'No tienes permiso para realizar esta acción.';
  if (status === 404) return 'No se encontró la información solicitada.';
  if (status === 409) return 'La operación entra en conflicto con información existente.';
  if (status === 429) return 'Has realizado demasiados intentos. Espera un momento e intenta nuevamente.';
  return unexpectedMessage(reference);
}

function normalizeBody(value: unknown): ApiErrorBody {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as ApiErrorBody;
  }
  if (typeof value === 'string') return { message: value };
  return {};
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function firstValidationMessage(body: ApiErrorBody): string {
  const fieldMessage = Object.values(body.errors ?? {})
    .flatMap((messages) => messages ?? [])
    .find(isSafeMessage);
  if (fieldMessage) return fieldMessage;
  return body.globalErrors?.find(isSafeMessage) ?? '';
}

function isSafeMessage(message: string): boolean {
  return Boolean(message.trim()) && !TECHNICAL_TEXT.test(message);
}

function unexpectedMessage(reference: string): string {
  const suffix = reference ? ` Código de referencia: ${reference}.` : '';
  return `Ocurrió un error inesperado. Inténtalo nuevamente. Si el problema continúa, comunícate con soporte.${suffix}`;
}

/**
 * Presentación completa de un error de la API para un bloque de pantalla:
 * título, mensaje, pendientes, acción que lleva a resolverlo y, si el
 * servidor lo dijo, el permiso que falta.
 */
export interface ApiErrorPresentation {
  code: string;
  title: string;
  message: string;
  items: string[];
  action: ErrorAction | null;
  permissions: string[];
  reference: string;
}

export function apiErrorPresentation(error: unknown, fallback: string): ApiErrorPresentation {
  const envelope = objectRecord(error);
  const body = normalizeBody(envelope?.['error'] ?? envelope);
  const message = typeof body.message === 'string' ? body.message : fallback;
  return buildPresentation(body, message);
}

function buildPresentation(body: ApiErrorBody, message: string): ApiErrorPresentation {
  const code = typeof body.code === 'string' ? body.code : '';
  const entry = code ? ERROR_CATALOG[code] : undefined;
  const items = detailItems(body.details);
  return {
    code,
    title: entry?.title ?? '',
    // Con bloque propio los pendientes van en lista, no en la frase.
    message: entry && items.length ? entry.message : message,
    items,
    action: entry?.action ?? null,
    permissions: code === 'PERMISSION_DENIED' ? requiredPermissions(body.details) : [],
    reference: typeof body.requestId === 'string' ? body.requestId : ''
  };
}
