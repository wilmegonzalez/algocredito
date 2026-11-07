import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { DpopService } from './dpop.service';
import { SessionService } from './session.service';
import { TokenRefreshService } from './token-refresh.service';

describe('TokenRefreshService lifecycle', () => {
  let session: jasmine.SpyObj<SessionService>;
  let request: jasmine.Spy;
  let dpop: jasmine.SpyObj<DpopService>;
  beforeEach(() => {
    session = jasmine.createSpyObj('SessionService', ['session', 'accessTokenNeedsRefresh', 'clear', 'save']);
    session.session.and.returnValue(null);
    session.accessTokenNeedsRefresh.and.returnValue(true);
    dpop = jasmine.createSpyObj('DpopService', ['createProof', 'setNonce', 'reloadKey']);
    dpop.createProof.and.resolveTo('synthetic-proof'); dpop.setNonce.and.resolveTo(); dpop.reloadKey.and.resolveTo(null);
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
  it('a stale nonce is not a finished session: retries once with the nonce the server returned', async () => {
    request.and.returnValues(
      Promise.resolve(new Response(JSON.stringify({ code: 'DPOP_NONCE_MISMATCH' }), { status: 401, headers: { 'DPoP-Nonce': 'current-nonce' } })),
      Promise.resolve(new Response(JSON.stringify({ accessToken: 'synthetic-token', dpopNonce: 'next-nonce' }), { status: 200, headers: { 'DPoP-Nonce': 'next-nonce' } }))
    );
    const result = await TestBed.inject(TokenRefreshService).refresh();
    expect(result.accessToken).toBe('synthetic-token');
    expect(request).toHaveBeenCalledTimes(2);
    expect(dpop.createProof).toHaveBeenCalledTimes(2);
    expect(dpop.setNonce.calls.allArgs().flat()).toContain('current-nonce');
    expect(session.clear).not.toHaveBeenCalled();
  });
  it('a second stale nonce ends the session without a third attempt', async () => {
    request.and.callFake(() => Promise.resolve(new Response(JSON.stringify({ code: 'DPOP_NONCE_MISMATCH' }), { status: 401, headers: { 'DPoP-Nonce': 'current-nonce' } })));
    await TestBed.inject(TokenRefreshService).refresh().catch(() => undefined);
    expect(request).toHaveBeenCalledTimes(2);
    expect(session.clear).toHaveBeenCalledTimes(1);
  });
  it('reads the key another tab may have updated before signing the rotation', async () => {
    request.and.resolveTo(new Response(JSON.stringify({ accessToken: 'synthetic-token' }), { status: 200 }));
    await TestBed.inject(TokenRefreshService).refresh();
    expect(dpop.reloadKey).toHaveBeenCalledBefore(dpop.createProof);
  });
  it('stores the rotated nonce before announcing the new session', async () => {
    let storedBeforeSave = false;
    session.save.and.callFake(() => { storedBeforeSave = dpop.setNonce.calls.allArgs().flat().includes('body-nonce'); });
    request.and.resolveTo(new Response(JSON.stringify({ accessToken: 'synthetic-token', dpopNonce: 'body-nonce' }), { status: 200 }));
    await TestBed.inject(TokenRefreshService).refresh();
    expect(storedBeforeSave).toBeTrue();
  });
  it('refresh network failure retains session without retry', async () => {
    request.and.rejectWith(new TypeError('offline'));
    await TestBed.inject(TokenRefreshService).refresh().catch(() => undefined);
    expect(request).toHaveBeenCalledTimes(1); expect(session.clear).not.toHaveBeenCalled();
  });
});
