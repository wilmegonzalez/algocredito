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
const listedMethod = (patch: Record<string, unknown> = {}) => ({
  id: 31, marca: 'visa', ultimos_4: '1111', predeterminado: true, ...patch
});
const productionListedMethod = () => ({
  id: 36,
  proveedor: 'azul',
  ultimos_4: '0747',
  marca: 'visa',
  nombre_tarjetahabiente: 'Wilme Gonzalez',
  mes_expiracion: '11',
  anio_expiracion: '2028',
  activo: true,
  predeterminado: true,
  verificado: true,
  verificado_en: '2026-10-01T20:47:43.156Z',
  creado_en: '2026-10-01T20:47:43.156Z'
});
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

  it('descarta respuestas de una autorización reemplazada aunque el transporte ignore abort', async () => {
    let finish!:(value:Response)=>void;
    fetchSpy.and.returnValue(new Promise<Response>(resolve=>{finish=resolve;}));
    service.setSession(session());const old=service.listPaymentMethods();
    service.setSession({...session(),token:'sp_another_synthetic_session'});
    const assertion=expectAsync(old).toBeRejectedWith(jasmine.objectContaining({code:'SESSION_SUPERSEDED'}));
    finish(await response({success:true,data:[listedMethod()]}));await assertion;
  });

  it('no confunde un rechazo remoto de autorización vigente con su vencimiento', async () => {
    service.setSession(session());fetchSpy.and.callFake(()=>response({success:false},401));
    await expectAsync(service.listPaymentMethods()).toBeRejectedWith(jasmine.objectContaining({code:'SESSION_REJECTED'}));
  });

  it('lee la lista desde data y acepta una colección vacía', async () => {
    fetchSpy.and.callFake(() => response({ success: true, data: [] }));
    service.setSession(session());
    await expectAsync(service.listPaymentMethods()).toBeResolvedTo([]);
  });

  it('acepta y modela el fixture exacto observado en producción', async () => {
    fetchSpy.and.callFake(() => response({ success: true, data: [productionListedMethod()] }));
    service.setSession(session());

    const methods = await service.listPaymentMethods();

    expect(methods.length).toBe(1);
    expect(methods[0]).toEqual({
      id: 36, brand: 'visa', last4: '0747', isDefault: true,
      isActive: true, isVerified: true
    });
    expect(methods[0].id).toBe(36);
    expect(methods[0].last4).toBe('0747');
    expect(methods[0].brand).toBe('visa');
    expect(methods[0].isDefault).toBeTrue();
  });

  it('conserva verificado:false como dato informativo y no lo rechaza', async () => {
    fetchSpy.and.callFake(() => response({ success: true, data: [
      listedMethod({ activo: true, verificado: false })
    ] }));
    service.setSession(session());

    await expectAsync(service.listPaymentMethods()).toBeResolvedTo([
      { id: 31, brand: 'visa', last4: '1111', isDefault: true,
        isActive: true, isVerified: false }
    ]);
  });

  it('mantiene token y vencimiento de tarjeta fuera de Storage', async () => {
    const setItem = spyOn(Storage.prototype, 'setItem');
    fetchSpy.and.callFake(() => response({ success: true, data: [listedMethod()] }));
    service.setSession(session());
    await service.listPaymentMethods();
    expect(setItem).not.toHaveBeenCalled();
  });

  it('valida estrictamente la envoltura y los métodos recibidos', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, data: [
      listedMethod()
    ] }));
    await expectAsync(service.listPaymentMethods()).toBeResolvedTo([
      { id: 31, brand: 'visa', last4: '1111', isDefault: true }
    ]);

    for (const body of [
      { data: [] },
      { success: 'true', data: [] },
      { success: true, data: {} },
      { success: true, data: [{ id: '31', marca: 'visa', ultimos_4: '1111' }] },
      { success: true, data: [{ ...listedMethod(), ultimos_4: 1111 }] },
      { success: true, data: [listedMethod({ predeterminado: undefined })] },
      { success: true, data: [listedMethod({ anio_expiracion: 2030 })] },
      { success: true, data: [listedMethod({ mes_expiracion: '13' })] },
      { success: true, data: [listedMethod({ activo: 'true' })] },
      { success: true, data: [listedMethod({ verificado: 'true' })] },
      { success: true, data: [listedMethod({ verificado_en: 'yesterday' })] },
      { success: true, data: [listedMethod({ creado_en: '2026-02-30T20:47:43.156Z' })] },
      { success: true, data: [listedMethod({ creado_en: '2026-10-01' })] },
      { success: true, data: [listedMethod({ nombre_tarjetahabiente: 7 })] },
      { success: true, data: [listedMethod({ proveedor: 'azul', inesperado: true })] }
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

  it('envía los datos de tarjeta directo a AlgoBack e incluye browserInfo', async () => {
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
    expect(typeof sent.browserInfo).toBe('object');
    expect(Object.keys(sent.browserInfo).length).toBeGreaterThan(0);
  });

  it('rechaza predeterminado con tipo inválido aunque sea opcional en #14/#15', async () => {
    fetchSpy.and.callFake(() => response({ success: true,
      metodoPago: { id: 31, marca: 'visa', ultimos_4: '1111', predeterminado: 'sí' } }));
    service.setSession(session());
    await expectAsync(service.addPaymentMethod(card)).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'RESPONSE_INVALID'
    );
  });

  it('acepta iframes method/challenge del contrato y resuelve rutas relativas al origen recibido', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, requiere3DS: true,
      sid: 'sid_test_123', iframes: {
        method: '/pagos-3ds/method/sid_test_123',
        challenge: '/pagos-3ds/challenge/sid_test_123'
      } }));
    const method = await service.addPaymentMethod(card);
    expect(method).toEqual({ requiresThreeDs: true, sid: 'sid_test_123',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method/sid_test_123',
      challengeFrameUrl: 'https://billing.example.test/pagos-3ds/challenge/sid_test_123' });

    fetchSpy.and.callFake(() => response({ success: true, requiere3DS: true,
      sid: 'sid_test_123', iframes: {
        method: '/pagos-3ds/method/sid_test_123',
        challenge: 'https://evil.example/pagos-3ds/challenge/sid_test_123'
      } }));
    await expectAsync(service.addPaymentMethod(card)).toBeRejectedWithError(
      AlgoBackPaymentApiError, 'IFRAME_ORIGIN_REJECTED'
    );
  });

  it('reconoce el paso method real sin exigir un challenge que todavía no existe', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, requiere3DS: true,
      paso: 'method', sid: 'sid_test_123',
      methodFormUrl: 'https://billing.example.test/pagos-3ds/method-form/sid_test_123' }));
    const result: unknown = await service.addPaymentMethod(card);
    expect(result).toEqual({ requiresThreeDs: true,
      sid: 'sid_test_123',
      methodFrameUrl: 'https://billing.example.test/pagos-3ds/method-form/sid_test_123' });
  });

  it('valida el origen HTTPS de methodFormUrl con los mismos controles del formato anterior', async () => {
    service.setSession(session());
    for (const methodFormUrl of ['https://evil.example/method', 'http://billing.example.test/method',
      'https://user:password@billing.example.test/method']) {
      fetchSpy.and.callFake(() => response({success:true,requiere3DS:true,paso:'method',sid:'sid_test_123',methodFormUrl}));
      await expectAsync(service.addPaymentMethod(card)).toBeRejectedWithError(AlgoBackPaymentApiError,'IFRAME_ORIGIN_REJECTED');
    }
  });

  it('acepta el estado real procesando como no terminal y conserva validación estricta', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({success:true,data:{estado:'procesando'}}));
    expect((await service.threeDsStatus('sid_test_123')).state as string).toBe('procesando');
    fetchSpy.and.callFake(() => response({success:true,data:{estado:'unknown'}}));
    await expectAsync(service.threeDsStatus('sid_test_123')).toBeRejectedWith(jasmine.objectContaining({code:'RESPONSE_INVALID'}));
  });

  it('lee estado 3DS en la envoltura contractual, continúa con {} y reconsulta #15', async () => {
    service.setSession(session());
    let stateReads = 0;
    fetchSpy.and.callFake((url: string | URL | Request, options?: RequestInit) => {
      if (String(url).endsWith('/estado')) return response({ success: true,
        estado: ++stateReads === 1 ? 'pendiente' : 'aprobada' });
      expect(options?.body).toBe('{}');
      return response({ success: true });
    });
    expect((await service.threeDsStatus('sid_test_123')).state).toBe('pendiente');
    const continued = await service.continueThreeDs('sid_test_123');
    expect(continued.state).toBe('aprobada');
    for (const call of fetchSpy.calls.all()) expect((call.args[1] as RequestInit).credentials).toBe('omit');
    expect(fetchSpy.calls.allArgs().map(args => String(args[0]).split('/').pop()))
      .toEqual(['estado', 'continuar', 'estado']);
  });

  it('rechaza Challenge directo inseguro, incompleto o con paso desconocido',async()=>{
    service.setSession(session());
    for(const patch of [{challengeUrl:'https://evil.example/challenge'},{challengeUrl:'http://billing.example.test/challenge'},{challengeUrl:undefined},{paso:'unknown'}]){
      fetchSpy.and.returnValue(response({success:true,requiere3DS:true,paso:'challenge',sid:'sid_test_123',challengeUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123',...patch}));
      await expectAsync(service.addPaymentMethod(card)).toBeRejected();
    }
  });

  it('acepta Challenge directo sin Method ni iframes legacy',async()=>{
    service.setSession(session());fetchSpy.and.returnValue(response({success:true,requiere3DS:true,paso:'challenge',sid:'sid_test_123',challengeUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}));
    expect(await service.addPaymentMethod(card)).toEqual(jasmine.objectContaining({requiresThreeDs:true,step:'challenge',sid:'sid_test_123',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}));
    expect(fetchSpy.calls.count()).toBe(1);
  });

  it('abre el desafío devuelto por continuar sin perderlo en una segunda lectura', async () => {
    service.setSession(session());
    fetchSpy.and.returnValue(Promise.resolve(response({success:true,data:{estado:'desafio_pendiente',challengeUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}})));
    expect(await service.continueThreeDs('sid_test_123')).toEqual(jasmine.objectContaining({state:'desafio_pendiente',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}));
    expect(fetchSpy.calls.count()).toBe(1);
  });

  it('conserva el desafío en polling y rechaza URLs de otro origen',async()=>{
    service.setSession(session());
    fetchSpy.and.returnValue(Promise.resolve(response({success:true,data:{estado:'desafio_pendiente',challengeUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}})));
    expect(await service.threeDsStatus('sid_test_123')).toEqual(jasmine.objectContaining({state:'desafio_pendiente',challengeFrameUrl:'https://billing.example.test/pagos-3ds/challenge/sid_test_123'}));
    fetchSpy.and.returnValue(Promise.resolve(response({success:true,data:{estado:'desafio_pendiente',challengeUrl:'https://evil.example/challenge'}})));
    await expectAsync(service.continueThreeDs('sid_test_123')).toBeRejectedWith(jasmine.objectContaining({code:'IFRAME_ORIGIN_REJECTED'}));
  });

  it('lee aprobación real bajo data con metadata verificado, después de continuar 201', async () => {
    service.setSession(session());
    fetchSpy.and.callFake((url: string | URL | Request) => String(url).endsWith('/continuar')
      ? response({success:true,data:{verificado:true},anulacionOk:true},201)
      : response({success:true,data:{estado:'aprobada',metodoPago:{id:42,marca:'visa',ultimos_4:'4242',verificado:true}}}));
    expect(await service.continueThreeDs('sid_test_123')).toEqual({state:'aprobada',
      paymentMethod:{id:42,brand:'visa',last4:'4242',isDefault:false,isVerified:true}});
    expect(fetchSpy.calls.allArgs().map(args=>String(args[0]).split('/').pop())).toEqual(['continuar','estado']);
  });

  it('conserva aprobación e ID confiable si el estado solo devuelve metadata mínima del método', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(()=>response({success:true,data:{estado:'aprobada',metodoPago:{id:42,verificado:true}}}));
    expect(await service.threeDsStatus('sid_test_123')).toEqual({state:'aprobada',paymentMethodId:42});
  });

  it('no usa una aprobación sin ID válido para inferir un método ajeno', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(()=>response({success:true,data:{estado:'aprobada',metodoPago:{id:'42',verificado:true}}}));
    expect(await service.threeDsStatus('sid_test_123')).toEqual({state:'aprobada'});
  });

  it('conserva verificación confirmada por continuar si la lectura de estado falla después', async () => {
    service.setSession(session());
    fetchSpy.and.callFake((url:string|URL|Request)=>String(url).endsWith('/continuar')
      ? response({success:true,data:{verificado:true},anulacionOk:true},201)
      : Promise.reject(new TypeError('network unavailable')));
    const result:unknown = await service.continueThreeDs('sid_test_123');
    expect(result).toEqual({state:'pendiente',verificationConfirmed:true});
    expect(fetchSpy.calls.count()).toBe(2);
  });

  it('marca predeterminada en AlgoBack y nunca en el backend de la aplicación', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, message: 'ok' }));
    await service.makeDefault(30);
    expect(fetchSpy.calls.mostRecent().args[0])
      .toBe('https://billing.example.test/pago-externo/metodos-pago/30/predeterminado');
  });

  it('elimina directamente en AlgoBack con el id real y sin body', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: true, message: 'Metodo de pago eliminado' }));
    await expectAsync(service.deletePaymentMethod(31)).toBeResolvedTo({
      message: 'Metodo de pago eliminado'
    });
    const [url, options] = fetchSpy.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('https://billing.example.test/pago-externo/metodos-pago/31');
    expect(options.method).toBe('DELETE');
    expect(options.body).toBeUndefined();
    expect((options.headers as Record<string, string>)['Authorization']).toBe(`Bearer ${token}`);
    expect(options.credentials).toBe('omit');
  });

  it('preserva el mensaje contractual de error de eliminación sin exponer el token', async () => {
    service.setSession(session());
    fetchSpy.and.callFake(() => response({ success: false, code: 'TARJETA_EN_USO',
      message: 'Primero agrega otra tarjeta.' }, 409));
    try {
      await service.deletePaymentMethod(31);
      fail('la respuesta 409 debe rechazarse');
    } catch (error) {
      expect(error).toEqual(jasmine.any(AlgoBackPaymentApiError));
      expect((error as AlgoBackPaymentApiError).code).toBe('TARJETA_EN_USO');
      expect((error as AlgoBackPaymentApiError).providerMessage).toBe('Primero agrega otra tarjeta.');
    }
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

  it('no propaga PAN, CVC/CVV ni otros tokens sp_ en mensajes del proveedor', async () => {
    service.setSession(session());
    for (const message of ['PAN 4111111111111111 rechazado', 'CVC: 123 inválido',
      'CVV=1234', 'sp_other_ephemeral_token']) {
      fetchSpy.and.callFake(() => response({ success: false, message }, 403));
      try {
        await service.listPaymentMethods();
        fail('debe rechazar el error remoto');
      } catch (error) {
        expect(error instanceof AlgoBackPaymentApiError).toBeTrue();
        expect((error as AlgoBackPaymentApiError).providerMessage).toBeNull();
      }
    }
  });
});
