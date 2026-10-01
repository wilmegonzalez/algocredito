import { Injectable } from '@angular/core';
import type {
  AlgoBackPaymentMethod, AlgoBackPaymentSession
} from '../models/subscription.models';

export type ThreeDsState =
  | 'metodo_pendiente'
  | 'desafio_pendiente'
  | 'procesando'
  | 'aprobada'
  | 'rechazada';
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

export interface ThreeDsFlow {
  requiresThreeDs: true;
  sid: string;
  step: ThreeDsStep;
  frameUrl: string;
}

export type AddCardResult =
  | { requiresThreeDs: false; paymentMethod: AlgoBackPaymentMethod }
  | ThreeDsFlow;

export interface ThreeDsStatus {
  state: ThreeDsState;
  step?: ThreeDsStep;
  frameUrl?: string;
  paymentMethod?: AlgoBackPaymentMethod;
}

export class AlgoBackPaymentApiError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) {
    super(code);
    this.name = 'AlgoBackPaymentApiError';
  }
}

const ALLOWED_STATES = new Set<ThreeDsState>([
  'metodo_pendiente', 'desafio_pendiente', 'procesando', 'aprobada', 'rechazada'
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
    return payload['data'].map(readPaymentMethod);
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
    if (!isRecord(payload) || payload['success'] !== true || !isRecord(payload['data'])) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    const data = payload['data'];
    const state = data['estado'];
    if (typeof state !== 'string' || !ALLOWED_STATES.has(state as ThreeDsState)) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    const result: ThreeDsStatus = { state: state as ThreeDsState };
    if (data['paso'] !== undefined) result.step = readStep(data['paso']);
    const candidate = result.step === 'method' ? data['methodFormUrl'] : data['challengeUrl'];
    if (candidate !== undefined) result.frameUrl = this.validFrameUrl(candidate);
    if (data['metodoPago'] !== undefined) result.paymentMethod = readPaymentMethod(data['metodoPago']);
    return result;
  }

  async continueThreeDs(sid: string): Promise<ThreeDsStatus | ThreeDsFlow> {
    const payload = await this.request(
      `/pago-externo/3ds/${encodeURIComponent(validSid(sid))}/continuar`, 'POST', {}
    );
    if (!isRecord(payload) || payload['success'] !== true) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
    if (payload['requiere3DS'] === true) return this.readFlow(payload);
    if (isRecord(payload['data'])) {
      const data = payload['data'];
      const state = data['estado'];
      if (typeof state !== 'string' || !ALLOWED_STATES.has(state as ThreeDsState)) {
        throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
      }
      return { state: state as ThreeDsState };
    }
    throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
  }

  async makeDefault(id: number): Promise<void> {
    if (!Number.isSafeInteger(id) || id <= 0) throw new AlgoBackPaymentApiError('METHOD_INVALID');
    const payload = await this.request(
      `/pago-externo/metodos-pago/${id}/predeterminado`, 'POST', {}
    );
    if (!isRecord(payload) || payload['success'] !== true) {
      throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
    }
  }

  private readFlow(payload: Record<string, unknown>): ThreeDsFlow {
    const sid = validSid(payload['sid']);
    const step = readStep(payload['paso']);
    const candidate = step === 'method' ? payload['methodFormUrl'] : payload['challengeUrl'];
    return { requiresThreeDs: true, sid, step, frameUrl: this.validFrameUrl(candidate) };
  }

  private validFrameUrl(value: unknown): string {
    if (typeof value !== 'string') throw new AlgoBackPaymentApiError('IFRAME_URL_INVALID');
    const expected = this.requireSession().modalBaseUrl;
    const url = new URL(value);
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

  private async request(path: string, method: 'GET' | 'POST', body?: unknown): Promise<unknown> {
    const session = this.requireSession();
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
      const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (contentType.includes('text/html')) {
        // A successful SPA fallback can return index.html with HTTP 200. Do
        // not report that misleadingly as a malformed AlgoBack JSON payload.
        throw new AlgoBackPaymentApiError('MODAL_ROUTE_INVALID', response.status);
      }
      let payload: unknown = null;
      try { payload = await response.json(); } catch { /* error is normalized below */ }
      if (!response.ok) {
        const code = response.status === 401 ? 'SESSION_EXPIRED'
          : response.status === 404 ? 'METHOD_NOT_FOUND'
          : response.status === 422 ? 'CARD_INVALID'
          : response.status === 429 ? 'RATE_LIMITED'
          : response.status >= 500 ? 'PROVIDER_UNAVAILABLE' : 'REQUEST_REJECTED';
        throw new AlgoBackPaymentApiError(code, response.status);
      }
      return payload;
    } catch (error) {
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

function validSid(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{6,200}$/.test(value)) {
    throw new AlgoBackPaymentApiError('THREEDS_SESSION_INVALID');
  }
  return value;
}

function readStep(value: unknown): ThreeDsStep {
  if (value !== 'method' && value !== 'challenge') {
    throw new AlgoBackPaymentApiError('THREEDS_STEP_INVALID');
  }
  return value;
}

function readPaymentMethod(value: unknown): AlgoBackPaymentMethod {
  if (!isRecord(value) || !Number.isSafeInteger(value['id']) || Number(value['id']) <= 0
      || typeof value['marca'] !== 'string' || !/^\d{4}$/.test(String(value['ultimos_4']))
      || (value['predeterminado'] !== undefined
        && typeof value['predeterminado'] !== 'boolean')) {
    throw new AlgoBackPaymentApiError('RESPONSE_INVALID');
  }
  return { id: Number(value['id']), brand: value['marca'].slice(0, 30),
    last4: String(value['ultimos_4']), isDefault: value['predeterminado'] === true };
}
