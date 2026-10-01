import { TestBed } from '@angular/core/testing';
import {
  AlgoBackPaymentApiError, AlgoBackPaymentApiService, type CardInput
} from './algoback-payment-api.service';

const token = 'sp_ephemeral_test_token_never_real';
const session = () => ({
  token,
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  modalBaseUrl: 'https://billing.example.test'
});
const response = (body: unknown, status = 200) => Promise.resolve(new Response(
  JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }
));
const card: CardInput = {
  cardNumber: '4111111111111111', expiration: '12/29', cvc: '123',
  nombreTarjetahabiente: 'Persona Prueba', marcarPredeterminado: true,
  browserInfo: { language: 'es-DO', colorDepth: 24, screenWidth: 1280,
    screenHeight: 720, timeZone: 240 }
};

describe('AlgoBackPaymentApiService', () => {
  let service: AlgoBackPaymentApiService;
  let fetchSpy: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(AlgoBackPaymentApiService);
    fetchSpy = spyOn(globalThis, 'fetch');
  });

  afterEach(() => service.clear());

  it('mantiene token solo en memoria y usa credentials omit sin interceptores', async () => {
    const local = spyOn(Storage.prototype, 'setItem');
    const sessionStore = spyOn(Storage.prototype, 'getItem');
    fetchSpy.and.callFake(() => response({ success: true, data: [] }));
    service.setSession(session());
    await service.listPaymentMethods();
    const [url, options] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('https://billing.example.test/pago-externo/metodos-pago');
    expect(options.credentials).toBe('omit');
    expect((options.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${token}`);
    expect(local).not.toHaveBeenCalled();
    expect(sessionStore).not.toHaveBeenCalled();
  });

  it('lee la lista desde data y acepta una colección vacía', async () => {
    fetchSpy.and.callFake(() => response({ success: true, data: [] }));
    service.setSession(session());
    await expectAsync(service.listPaymentMethods()).toBeResolvedTo([]);
  });

  it('valida estrictamente la envoltura y los métodos recibidos', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, data: [
      { id: 31, marca: 'visa', ultimos_4: '1111', predeterminado: true }
    ] }));
    await expectAsync(service.listPaymentMethods()).toBeResolvedTo([
      { id: 31, brand: 'visa', last4: '1111', isDefault: true }
    ]);

    for (const body of [
      { data: [] },
      { success: 'true', data: [] },
      { success: true, data: {} },
      { success: true, data: [{ id: '31', marca: 'visa', ultimos_4: '1111' }] }
    ]) {
      fetchSpy.and.callFake(() => response(body));
      await expectAsync(service.listPaymentMethods()).toBeRejectedWithError(
        AlgoBackPaymentApiError, 'RESPONSE_INVALID'
      );
    }
  });

  it('distingue HTML de fallback y fallos reales de transporte', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => Promise.resolve(new Response('<!doctype html><html></html>', {
      status: 200, headers: { 'Content-Type': 'text/html' }
    })));
    await expectAsync(service.listPaymentMethods()).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'MODAL_ROUTE_INVALID'
    );

    fetchSpy.and.rejectWith(new TypeError('Failed to fetch'));
    await expectAsync(service.listPaymentMethods()).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'NETWORK_ERROR'
    );
  });

  it('envía PAN/CVC solo al origen AlgoBack y recoge exactamente browserInfo contractual', async () => {
    fetchSpy.and.callFake(() => response({ success: true,
      metodoPago: { id: 31, marca: 'visa', ultimos_4: '1111' } }));
    service.setSession(session());
    const result = await service.addPaymentMethod(card);
    expect(result.requiresThreeDs).toBeFalse();
    if (!result.requiresThreeDs) expect(result.paymentMethod.isDefault).toBeFalse();
    const [url, options] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url.startsWith('https://billing.example.test/pago-externo/')).toBeTrue();
    const sent = JSON.parse(String(options.body));
    expect(sent.cardNumber).toBe(card.cardNumber);
    expect(sent.cvc).toBe(card.cvc);
    expect(Object.keys(sent.browserInfo).sort()).toEqual(
      ['colorDepth', 'language', 'screenHeight', 'screenWidth', 'timeZone']
    );
  });

  it('rechaza predeterminado con tipo inválido aunque sea opcional en #14/#15', async () => {
    fetchSpy.and.callFake(() => response({ success: true,
      metodoPago: { id: 31, marca: 'visa', ultimos_4: '1111', predeterminado: 'sí' } }));
    service.setSession(session());
    await expectAsync(service.addPaymentMethod(card)).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'RESPONSE_INVALID'
    );
  });

  it('acepta flujo method/challenge real y rechaza iframe de otro origen', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, requiere3DS: true,
      paso: 'method', sid: 'sid_test_123',
      methodFormUrl: 'https://billing.example.test/3ds/method/sid_test_123' }));
    const method = await service.addPaymentMethod(card);
    expect(method).toEqual({ requiresThreeDs: true, step: 'method', sid: 'sid_test_123',
      frameUrl: 'https://billing.example.test/3ds/method/sid_test_123' });

    fetchSpy.and.callFake(() => response({ success: true, requiere3DS: true,
      paso: 'challenge', sid: 'sid_test_123',
      challengeUrl: 'https://evil.example/3ds/challenge/sid_test_123' }));
    await expectAsync(service.addPaymentMethod(card)).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'IFRAME_ORIGIN_REJECTED'
    );
  });

  it('lee estados 3DS exactos, continúa con {} y evita cookies', async () => {
    service.setSession(session());
    fetchSpy.and.callFake((url: string | URL | Request, options?: RequestInit) => {
      if (String(url).endsWith('/estado')) return response({ success: true,
        data: { estado: 'procesando' } });
      expect(options?.body).toBe('{}');
      return response({ success: true, data: { estado: 'aprobada' } });
    });
    expect((await service.threeDsStatus('sid_test_123')).state).toBe('procesando');
    const continued = await service.continueThreeDs('sid_test_123');
    expect('state' in continued ? continued.state : null).toBe('aprobada');
    for (const call of fetchSpy.calls.all()) expect((call.args[1] as RequestInit).credentials).toBe('omit');
  });

  it('marca predeterminada en AlgoBack y nunca en el backend de la aplicación', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, message: 'ok' }));
    await service.makeDefault(30);
    expect(fetchSpy.calls.mostRecent().args[0])
      .toBe('https://billing.example.test/pago-externo/metodos-pago/30/predeterminado');
  });

  it('rechaza sesión expirada, método ajeno, 429 y 5xx con errores seguros', async () => {
    expect(() => service.setSession({ ...session(), expiresAt: '2020-01-01T00:00:00Z' }))
      .toThrowError(AlgoBackPaymentApiError, 'SESSION_INVALID');
    for (const [status, code] of [[404, 'METHOD_NOT_FOUND'], [429, 'RATE_LIMITED'],
      [503, 'PROVIDER_UNAVAILABLE']] as const) {
      service.setSession(session());
      fetchSpy.and.callFake(() => response({ secret: token }, status));
      await expectAsync(service.listPaymentMethods()).toBeRejectedWithError(
        AlgoBackPaymentApiError, code
      );
    }
  });

  it('clear aborta peticiones activas y elimina la sesión', async () => {
    let signal: AbortSignal | undefined;
    fetchSpy.and.callFake((_url: string | URL | Request, options?: RequestInit) => {
      signal = options?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });
    service.setSession(session());
    void service.listPaymentMethods();
    await Promise.resolve();
    service.clear();
    expect(signal?.aborted).toBeTrue();
    await expectAsync(service.listPaymentMethods()).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'SESSION_EXPIRED'
    );
  });
});
