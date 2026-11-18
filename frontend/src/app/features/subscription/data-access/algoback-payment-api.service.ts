import { Injectable } from '@angular/core';
import type {
  AlgoBackPaymentMethod, AlgoBackPaymentSession
} from '../models/subscription.models';

export type ThreeDsState = 'aprobada' | 'rechazada' | 'pendiente' | 'procesando' | 'desafio_pendiente' | 'cancelada' | 'expirada';
export type ThreeDsStep = 'method' | 'challenge';

export interface CardInput {
  cardNumber: string;
  expiration: string;
  cvc: string;
  nombreTarjetahabiente: string;
  marcarPredeterminado: boolean;
  browserInfo: {
    language: string;
    colorDepth: number;
    screenWidth: number;
    screenHeight: number;
    timeZone: number;
  };
}

export type ThreeDsFlow =
  | { requiresThreeDs: true; sid: string; step?: 'method'; methodFrameUrl: string; challengeFrameUrl?: string }
  | { requiresThreeDs: true; sid: string; step: 'challenge'; challengeFrameUrl: string; methodFrameUrl?: never };

export type AddCardResult =
  | { requiresThreeDs: false; paymentMethod: AlgoBackPaymentMethod }
  | ThreeDsFlow;

export interface ThreeDsStatus {
  state: ThreeDsState;
  paymentMethod?: AlgoBackPaymentMethod;
  paymentMethodId?: number;
  verificationConfirmed?: boolean;
  challengeFrameUrl?: string;
}

export class AlgoBackPaymentApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
    readonly providerMessage: string | null = null
  ) {
    super(code);
    this.name = 'AlgoBackPaymentApiError';
  }
}

const ALLOWED_STATES = new Set<ThreeDsState>(['aprobada', 'rechazada', 'pendiente', 'procesando', 'desafio_pendiente', 'cancelada', 'expirada']);
const PROVIDER_ERROR_CODES = new Set([
  'PROPOSITO_INCORRECTO', 'DATOS_INVALIDOS', 'COBRO_EN_CURSO', 'NOT_FOUND',
  'RECURRENTE_DE_OTRAS_EMPRESAS', 'TARJETA_EN_USO'
]);

/**
 * Única frontera del navegador hacia /pago-externo/*.
 *
 * Usa fetch deliberadamente: así no pasa por los interceptores de la aplicación,
 * no recibe DPoP, cookies, contexto de sucursal ni telemetría de HttpClient.
 */
@Injectable({ providedIn: 'root' })
export class AlgoBackPaymentApiService {
  private session: AlgoBackPaymentSession | null = null;
  private generation = 0;
  private readonly inFlight = new Set<AbortController>();

  setSession(session: AlgoBackPaymentSession): void {
    const origin = this.validOrigin(session.modalBaseUrl);
    const expiresAt = Date.parse(session.expiresAt);
    if (!session.token || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      throw new AlgoBackPaymentApiError('SESSION_INVALID');
    }
    this.clear();
    this.session = { ...session, modalBaseUrl: origin };
  }

  clear(): void {
    this.generation++;
    for (const controller of this.inFlight) controller.abort();
    this.inFlight.clear();
    this.session = null;
  }

  isExpired(): boolean {
    return !this.session || Date.parse(this.session.expiresAt) <= Date.now();
  }

  expiresAt(): string | null {
    return this.session?.expiresAt ?? null;
  }

  async listPaymentMethods(): Promise<AlgoBackPaymentMethod[]> {
    const payload = await this.request('/pago-externo/metodos-pago', 'GET');
    if (!isRecord(payload) || payload['success'] !== true || !Array.isArray(payload['data'])) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    return payload['data'].map(readListedPaymentMethod);
  }

  async addPaymentMethod(card: CardInput): Promise<AddCardResult> {
    const payload = await this.request('/pago-externo/metodos-pago', 'POST', card);
    if (!isRecord(payload) || payload['success'] !== true) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    if (payload['requiere3DS'] === true) return this.readFlow(payload);
    return { requiresThreeDs: false, paymentMethod: readPaymentMethod(payload['metodoPago']) };
  }

  async threeDsStatus(sid: string): Promise<ThreeDsStatus> {
    const payload = await this.request(
      `/pago-externo/3ds/${encodeURIComponent(validSid(sid))}/estado`, 'GET'
    );
    return this.readThreeDsStatus(payload);
  }

  private readThreeDsStatus(payload: unknown): ThreeDsStatus {
    if (!isRecord(payload) || payload['success'] !== true) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    // Current provider uses data; keep the documented legacy envelope too.
    const data = 'data' in payload ? payload['data'] : payload;
    if (!isRecord(data)) throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    const state = data['estado'];
    if (typeof state !== 'string' || !ALLOWED_STATES.has(state as ThreeDsState)) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    const result: ThreeDsStatus = { state: state as ThreeDsState };
    if (data['challengeUrl'] !== undefined) result.challengeFrameUrl = this.validFrameUrl(data['challengeUrl']);
    if (data['metodoPago'] !== undefined) {
      try { result.paymentMethod = readPaymentMethod(data['metodoPago']); }
      catch (error) {
        // Approved bank outcome is still authoritative, but invalid/missing
        // method metadata cannot be used to claim registration completion.
        if (result.state !== 'aprobada') throw error;
        const method = data['metodoPago'];
        if (isRecord(method) && typeof method['id'] === 'number'
            && Number.isSafeInteger(method['id']) && method['id'] > 0) {
          result.paymentMethodId = method['id'];
        }
      }
    }
    return result;
  }

  async continueThreeDs(sid: string): Promise<ThreeDsStatus> {
    const valid = encodeURIComponent(validSid(sid));
    const payload = await this.request(`/pago-externo/3ds/${valid}/continuar`, 'POST', {});
    // A challenge is the next step, not approval. Its URL is authoritative only
    // after validating the same trusted provider origin as the initial frames.
    if (isRecord(payload) && payload['success'] === true && isRecord(payload['data'])
        && payload['data']['estado'] === 'desafio_pendiente') return this.readThreeDsStatus(payload);
    const verified = isRecord(payload) && payload['success'] === true
      && isRecord(payload['data']) && payload['data']['verificado'] === true;
    try { return await this.threeDsStatus(sid); }
    catch (error) {
      if (!verified || !(error instanceof AlgoBackPaymentApiError) || error.code === 'SESSION_SUPERSEDED') throw error;
      // The POST confirmed verification, but a failed status read does not
      // identify the method or prove final registration. Keep it pending.
      return {state:'pendiente',verificationConfirmed:true};
    }
  }

  async makeDefault(id: number): Promise<void> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new AlgoBackPaymentApiError('METHOD_INVALID');
    const payload = await this.request(
      `/pago-externo/metodos-pago/${id}/predeterminado`, 'POST', {}
    );
    if (!isSuccessMessage(payload)) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
  }

  async deletePaymentMethod(id: number): Promise<{ message: string }> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new AlgoBackPaymentApiError('METHOD_INVALID');
    const payload = await this.request(`/pago-externo/metodos-pago/${id}`, 'DELETE');
    if (!isSuccessMessage(payload)) throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    return { message: payload['message'] };
  }

  private readFlow(payload: Record<string, unknown>): ThreeDsFlow {
    const sid = validSid(payload['sid']);
    // Current provider response supplies only the method stage. A challenge
    // must come from the provider; never manufacture its URL from the sid.
    if (payload['paso'] === 'method') {
      return { requiresThreeDs: true, sid,
        methodFrameUrl: this.validFrameUrl(payload['methodFormUrl']) };
    }
    if (payload['paso'] === 'challenge') return { requiresThreeDs: true, sid, step: 'challenge',
      challengeFrameUrl: this.validFrameUrl(payload['challengeUrl']) };
    if (payload['paso'] !== undefined) throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    const iframes = payload['iframes'];
    if (!isRecord(iframes) || typeof iframes['method'] !== 'string'
        || typeof iframes['challenge'] !== 'string'
        || Object.keys(iframes).some(key => key !== 'method' && key !== 'challenge')) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    return { requiresThreeDs: true, sid,
      methodFrameUrl: this.validFrameUrl(iframes['method']),
      challengeFrameUrl: this.validFrameUrl(iframes['challenge']) };
  }

  private validFrameUrl(value: unknown): string {
    if (typeof value !== 'string') throw new AlgoBackPaymentApiError('IFRAME_URL_INVALID');
    const expected = this.requireSession().modalBaseUrl;
    let url: URL;
    try { url = new URL(value, `${expected}/`); }
    catch { throw new AlgoBackPaymentApiError('IFRAME_URL_INVALID'); }
    if (url.origin !== expected || url.protocol !== 'https:' || url.username || url.password) {
      throw new AlgoBackPaymentApiError('IFRAME_ORIGIN_REJECTED');
    }
    return url.href;
  }

  private validOrigin(value: string): string {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
        || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new AlgoBackPaymentApiError('MODAL_ORIGIN_INVALID');
    }
    return url.origin;
  }

  private requireSession(): AlgoBackPaymentSession {
    if (this.isExpired()) {
      this.clear();
      throw new AlgoBackPaymentApiError('SESSION_EXPIRED', 401);
    }
    return this.session!;
  }

  private async request(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<unknown> {
    const session = this.requireSession();
    const generation = this.generation;
    const assertCurrent = () => {
      if (generation !== this.generation) throw new AlgoBackPaymentApiError('SESSION_SUPERSEDED');
    };
    const controller = new AbortController();
    this.inFlight.add(controller);
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(session.modalBaseUrl + path, {
        method,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${session.token}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {})
        },
        ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {})
      });
      assertCurrent();
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (contentType.includes('text/html')) {
        // A successful SPA fallback can return index.html with HTTP 200. Do
        // not report that misleadingly as a malformed AlgoBack JSON payload.
        throw new AlgoBackPaymentApiError('MODAL_ROUTE_INVALID', response.status);
      }
      let payload: unknown = null;
      try { payload = await response.json(); } catch { /* error is normalized below */ }
      assertCurrent();
      if (!response.ok) {
        const remoteCode = isRecord(payload) && typeof payload['code'] === 'string'
          && PROVIDER_ERROR_CODES.has(payload['code']) ? payload['code'] : null;
        const code = remoteCode ?? (response.status === 401 ? (Date.parse(session.expiresAt) <= Date.now() ? 'SESSION_EXPIRED' : 'SESSION_REJECTED')
          : response.status === 404 ? 'METHOD_NOT_FOUND'
          : response.status === 422 ? 'CARD_INVALID'
          : response.status === 429 ? 'RATE_LIMITED'
          : response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'REQUEST_REJECTED');
        const providerMessage = isRecord(payload)
          ? safeProviderMessage(payload['message'], session.token) : null;
        throw new AlgoBackPaymentApiError(code, response.status, providerMessage);
      }
      return payload;
    } catch (error) {
      assertCurrent();
      if (error instanceof AlgoBackPaymentApiError) throw error;
      throw new AlgoBackPaymentApiError(
        controller.signal.aborted ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR'
      );
    } finally {
      window.clearTimeout(timeout);
      this.inFlight.delete(controller);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSuccessMessage(value: unknown): value is Record<string, unknown> & { message: string } {
  return isRecord(value) && value['success'] === true
    && typeof value['message'] === 'string' && value['message'].trim().length > 0;
}

function safeProviderMessage(value: unknown, token: string): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  const message = value.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  if (!message || message.includes(token) || /(?:\d[ -]?){12,19}/.test(message)
      || /\b(?:cvc|cvv)\s*[:=]?\s*\d{3,4}\b/i.test(message)
      || /\bsp_[A-Za-z0-9_-]+/.test(message)) return null;
  return message;
}

function validSid(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{6,200}$/.test(value)) {
    throw new AlgoBackPaymentApiError('THREEDS_SESSION_INVALID');
  }
  return value;
}

function readPaymentMethod(value: unknown): AlgoBackPaymentMethod {
  if (!isRecord(value) || !hasOnlyKeys(value, LISTED_PAYMENT_METHOD_KEYS)
      || !isOptionalString(value, 'proveedor')
      || !isOptionalString(value, 'nombre_tarjetahabiente')
      || !isOptionalMonth(value, 'mes_expiracion')
      || !isOptionalYear(value, 'anio_expiracion')
      || !isOptionalBoolean(value, 'activo')
      || !isOptionalBoolean(value, 'verificado')
      || !isOptionalIsoDateTime(value, 'verificado_en')
      || !isOptionalIsoDateTime(value, 'creado_en')) {
    throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
  }
  const method = readPaymentMethodCore(value);
  if (typeof value['activo'] === 'boolean') method.isActive = value['activo'];
  if (typeof value['verificado'] === 'boolean') method.isVerified = value['verificado'];
  return method;
}

function readListedPaymentMethod(value: unknown): AlgoBackPaymentMethod {
  if (!isRecord(value) || typeof value['predeterminado'] !== 'boolean') {
    throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
  }
  return readPaymentMethod(value);
}

const PAYMENT_METHOD_KEYS = ['id', 'marca', 'ultimos_4', 'predeterminado'];
const LISTED_PAYMENT_METHOD_KEYS = [
  ...PAYMENT_METHOD_KEYS, 'proveedor', 'nombre_tarjetahabiente', 'mes_expiracion',
  'anio_expiracion', 'activo', 'verificado', 'verificado_en', 'creado_en'
];

function readPaymentMethodCore(value: Record<string, unknown>): AlgoBackPaymentMethod {
  const id = value['id'];
  const brand = value['marca'];
  const last4 = value['ultimos_4'];
  const isDefault = value['predeterminado'];
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0
      || typeof brand !== 'string' || !brand.trim()
      || typeof last4 !== 'string' || !/^\d{4}$/.test(last4)
      || (isDefault !== undefined && typeof isDefault !== 'boolean')) {
    throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
  }
  return {
    id, brand: brand.trim().slice(0, 30), last4,
    isDefault: isDefault === true
  };
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function isOptionalString(value: Record<string, unknown>, key: string): boolean {
  return !(key in value) || typeof value[key] === 'string';
}

function isOptionalBoolean(value: Record<string, unknown>, key: string): boolean {
  return !(key in value) || typeof value[key] === 'boolean';
}

function isOptionalMonth(value: Record<string, unknown>, key: string): boolean {
  return !(key in value) || (typeof value[key] === 'string'
    && /^(0[1-9]|1[0-2])$/.test(value[key]));
}

function isOptionalYear(value: Record<string, unknown>, key: string): boolean {
  return !(key in value) || (typeof value[key] === 'string' && /^\d{4}$/.test(value[key]));
}

function isOptionalIsoDateTime(value: Record<string, unknown>, key: string): boolean {
  if (!(key in value)) return true;
  const candidate = value[key];
  if (typeof candidate !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(candidate);
  if (!match || !Number.isFinite(Date.parse(candidate))) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[8] === undefined ? 0 : Number(match[8]);
  const offsetMinute = match[9] === undefined ? 0 : Number(match[9]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth
    && hour <= 23 && minute <= 59 && second <= 59
    && offsetHour <= 23 && offsetMinute <= 59;
}
