import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { DpopService } from './dpop.service';
import { SessionService } from './session.service';
import { TokenRefreshService } from './token-refresh.service';

describe('TokenRefreshService lifecycle', () => {
  let session: jasmine.SpyObj<SessionService>;
  let request: jasmine.Spy;
  beforeEach(() => {
    session = jasmine.createSpyObj('SessionService', ['session', 'accessTokenNeedsRefresh', 'clear', 'save']);
    session.session.and.returnValue(null);
    session.accessTokenNeedsRefresh.and.returnValue(true);
    const dpop = jasmine.createSpyObj('DpopService', ['createProof', 'setNonce']);
    dpop.createProof.and.resolveTo('synthetic-proof'); dpop.setNonce.and.resolveTo();
    request = spyOn(window, 'fetch');
    TestBed.configureTestingModule({ providers: [
      { provide: SessionService, useValue: session }, { provide: DpopService, useValue: dpop }
    ] });
  });
  it('transient refresh 429 preserves session and carries Retry-After', async () => {
    request.and.resolveTo(new Response(JSON.stringify({ code: 'RATE_LIMITED' }), { status: 429, headers: { 'Retry-After': '43' } }));
    const failure = await TestBed.inject(TokenRefreshService).refresh().catch((error: unknown) => error);
    expect(failure instanceof HttpErrorResponse).toBeTrue();
    expect((failure as HttpErrorResponse).headers.get('Retry-After')).toBe('43');
    expect(session.clear).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('five simultaneous refresh calls share one rotation', async () => {
    request.and.resolveTo(new Response(JSON.stringify({ accessToken: 'synthetic-token' }), { status: 200 }));
    const service = TestBed.inject(TokenRefreshService);
    const results = await Promise.all(Array.from({ length: 5 }, () => service.refresh()));
    expect(request).toHaveBeenCalledTimes(1);
    expect(results.every(value => value === results[0])).toBeTrue();
  });
  it('a server-rejected token triggers a rotation even if local expiration looks valid', async () => {
    session.session.and.returnValue({ accessToken: 'rejected-token' } as ReturnType<SessionService['session']>);
    session.accessTokenNeedsRefresh.and.returnValue(false);
    request.and.resolveTo(new Response(JSON.stringify({ accessToken: 'replacement-token' }), { status: 200 }));
    const service = TestBed.inject(TokenRefreshService);
    await Reflect.apply(service.refresh, service, ['rejected-token']);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('invalid refresh terminates once and never retries automatically', async () => {
    request.and.resolveTo(new Response(JSON.stringify({ code: 'REFRESH_TOKEN_INVALID' }), { status: 401 }));
    const service = TestBed.inject(TokenRefreshService);
    await Promise.allSettled(Array.from({ length: 5 }, () => service.refresh()));
    expect(request).toHaveBeenCalledTimes(1);
    expect(session.clear).toHaveBeenCalledTimes(1);
  });
  it('refresh network failure retains session without retry', async () => {
    request.and.rejectWith(new TypeError('offline'));
    await TestBed.inject(TokenRefreshService).refresh().catch(() => undefined);
    expect(request).toHaveBeenCalledTimes(1); expect(session.clear).not.toHaveBeenCalled();
  });
});
