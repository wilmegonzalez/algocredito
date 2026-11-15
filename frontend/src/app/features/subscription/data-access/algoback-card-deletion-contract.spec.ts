import { TestBed } from '@angular/core/testing';
import { AlgoBackPaymentApiService } from './algoback-payment-api.service';

// These tests characterize the existing consumer, not AlgoBack's implementation
// of obligations, transaction locks or idempotency. No payment is performed.
describe('AlgoBack card deletion: existing contract boundary', () => {
  let service: AlgoBackPaymentApiService;
  let transport: jasmine.Spy;
  const token = 'synthetic_delete_capability_never_real';
  const reply = (body: unknown, status = 200) => Promise.resolve(new Response(
    JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }
  ));
  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(AlgoBackPaymentApiService);
    transport = spyOn(globalThis, 'fetch');
    service.setSession({ token, expiresAt: new Date(Date.now() + 60000).toISOString(),
      modalBaseUrl: 'https://payments.example.test' });
  });
  afterEach(() => service.clear());

  it('#22 sends the real method ID with an ephemeral bearer, without cookies or a charge', async () => {
    transport.and.callFake(() => reply({ success: true, message: 'Desvinculada' }));
    await expectAsync(service.deletePaymentMethod(31)).toBeResolvedTo({ message: 'Desvinculada' });
    const [url, options] = transport.calls.mostRecent().args as [string, RequestInit];
    expect(url).toBe('https://payments.example.test/pago-externo/metodos-pago/31');
    expect(options.method).toBe('DELETE'); expect(options.credentials).toBe('omit');
    expect(options.body).toBeUndefined();
    expect(new Headers(options.headers).get('Authorization')).toBe(`Bearer ${token}`);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('#13 lists masked methods, without certifying absence of obligations', async () => {
    transport.and.callFake(() => reply({ success: true, data: [
      { id: 31, marca: 'visa', ultimos_4: '0747', predeterminado: true }
    ] }));
    expect(await service.listPaymentMethods()).toEqual([
      { id: 31, brand: 'visa', last4: '0747', isDefault: true }
    ]);
    expect(transport.calls.mostRecent().args[1].method).toBe('GET');
  });

  for (const [status, code] of [
    [409, 'COBRO_EN_CURSO'], [409, 'TARJETA_EN_USO'],
    [409, 'RECURRENTE_DE_OTRAS_EMPRESAS'], [403, 'PROPOSITO_INCORRECTO'],
    [503, 'PROVIDER_UNAVAILABLE'], [404, 'METHOD_NOT_FOUND']
  ] as const) {
    it(`#22 preserves ${code} and never retries or substitutes another card`, async () => {
      transport.and.callFake(() => reply({ success: false, code }, status));
      await expectAsync(service.deletePaymentMethod(31)).toBeRejectedWith(
        jasmine.objectContaining({ code, status })
      );
      expect(transport).toHaveBeenCalledTimes(1);
      expect(transport.calls.mostRecent().args[0]).toContain('/metodos-pago/31');
    });
  }

  it('a lost DELETE response is uncertain: no success, automatic retry or compensating payment', async () => {
    transport.and.rejectWith(new TypeError('Synthetic lost response after provider commit'));
    await expectAsync(service.deletePaymentMethod(31)).toBeRejectedWith(
      jasmine.objectContaining({ code: 'NETWORK_ERROR' })
    );
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.calls.mostRecent().args[1].method).toBe('DELETE');
  });

  it('an explicit repeated DELETE does not turn a provider404 into a success receipt', async () => {
    transport.and.returnValues(reply({ success: true, message: 'Desvinculada' }),
      reply({ success: false }, 404));
    await service.deletePaymentMethod(31);
    await expectAsync(service.deletePaymentMethod(31)).toBeRejectedWith(
      jasmine.objectContaining({ code: 'METHOD_NOT_FOUND' })
    );
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.calls.allArgs().every(([url, options]) =>
      url.endsWith('/metodos-pago/31') && options.method === 'DELETE')).toBeTrue();
    // There is no request key/receipt in the current #22 consumer. This
    // observation does not establish whether the remote server is idempotent.
    expect(new Headers(transport.calls.mostRecent().args[1].headers).has('Idempotency-Key')).toBeFalse();
  });
});
