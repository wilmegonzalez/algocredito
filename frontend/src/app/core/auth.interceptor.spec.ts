import {
  HttpErrorResponse,
  HttpEvent,
  HttpHandlerFn,
  HttpHeaders,
  HttpRequest,
  HttpResponse
} from '@angular/common/http';
import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { firstValueFrom, Observable, of, tap, throwError } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { BranchSelectionService } from './branch-selection.service';
import { DpopService } from './dpop.service';
import { SessionService } from './session.service';
import { TokenRefreshService } from './token-refresh.service';

describe('authInterceptor', () => {
  let session: jasmine.SpyObj<SessionService>;
  let dpop: jasmine.SpyObj<DpopService>;
  let refresh: jasmine.SpyObj<TokenRefreshService>;
  let router: jasmine.SpyObj<Router>;
  let branches: jasmine.SpyObj<BranchSelectionService>;

  beforeEach(() => {
    session = jasmine.createSpyObj<SessionService>('SessionService', [
      'accessToken',
      'accessTokenNeedsRefresh',
      'clear',
      'session',
      'canWriteModule',
      'moduleWriteMessage',
      'markPasswordChangeRequired',
      'markSubscriptionReadOnly'
    ]);
    session.accessToken.and.returnValue('access-token');
    session.accessTokenNeedsRefresh.and.returnValue(false);
    session.session.and.returnValue(null);
    session.canWriteModule.and.returnValue(true);
    session.moduleWriteMessage.and.returnValue('Disponible a partir del plan Avanzado');

    dpop = jasmine.createSpyObj<DpopService>('DpopService', [
      'rotateKey',
      'publicJwk',
      'deviceName',
      'createProof',
      'setNonce',
      'removeKey'
    ]);
    dpop.rotateKey.and.resolveTo({} as Awaited<ReturnType<DpopService['rotateKey']>>);
    dpop.publicJwk.and.resolveTo({ kty: 'EC', crv: 'P-256', x: 'x', y: 'y' });
    dpop.deviceName.and.returnValue('Navegador de prueba');
    dpop.createProof.and.resolveTo('signed-proof');
    dpop.setNonce.and.resolveTo();
    dpop.removeKey.and.resolveTo();

    refresh = jasmine.createSpyObj<TokenRefreshService>('TokenRefreshService', ['refresh']);
    refresh.refresh.and.resolveTo({} as Awaited<ReturnType<TokenRefreshService['refresh']>>);
    router = jasmine.createSpyObj<Router>('Router', ['navigate']);
    router.navigate.and.resolveTo(true);
    branches = jasmine.createSpyObj<BranchSelectionService>('BranchSelectionService', ['headerValue']);
    branches.headerValue.and.returnValue('branch-123');

    TestBed.configureTestingModule({
      providers: [
        { provide: SessionService, useValue: session },
        { provide: DpopService, useValue: dpop },
        { provide: TokenRefreshService, useValue: refresh },
        { provide: Router, useValue: router },
        { provide: BranchSelectionService, useValue: branches }
      ]
    });
  });

  const nonceMismatch = (nonce: string, url = '/api/clients') => new HttpErrorResponse({
    status: 401, url, error: { code: 'DPOP_NONCE_MISMATCH' },
    headers: new HttpHeaders({ 'DPoP-Nonce': nonce })
  });

  it('un nonce desactualizado se corrige sin rotar la sesión ni cerrar sesión', async () => {
    let calls = 0;
    const next = jasmine.createSpy('next').and.callFake(() => ++calls === 1
      ? throwError(() => nonceMismatch('current-nonce'))
      : of(new HttpResponse({ status: 200 })));
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('GET', '/api/clients'), next)));
    expect(next).toHaveBeenCalledTimes(2);
    expect(dpop.setNonce).toHaveBeenCalledWith('current-nonce');
    expect(dpop.createProof).toHaveBeenCalledTimes(2);
    expect(refresh.refresh).not.toHaveBeenCalled();
    expect(session.clear).not.toHaveBeenCalled();
  });

  it('una escritura rechazada por nonce se reenvía una vez: el servidor no llegó a procesarla', async () => {
    let calls = 0;
    const next = jasmine.createSpy('next').and.callFake(() => ++calls === 1
      ? throwError(() => nonceMismatch('current-nonce', '/api/payments'))
      : of(new HttpResponse({ status: 201 })));
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('POST', '/api/payments', {}), next)));
    expect(next).toHaveBeenCalledTimes(2);
    expect(refresh.refresh).not.toHaveBeenCalled();
  });

  it('un segundo rechazo por nonce pasa a la renovación normal y queda acotado', async () => {
    const next = jasmine.createSpy('next').and.callFake(() => throwError(() => nonceMismatch('current-nonce')));
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('GET', '/api/clients'), next))).catch(() => undefined);
    expect(next).toHaveBeenCalledTimes(3);
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(session.clear).not.toHaveBeenCalled();
  });

  it('una respuesta de un token anterior no devuelve su nonce a la pestaña', async () => {
    const next = jasmine.createSpy('next').and.callFake(() => {
      session.accessToken.and.returnValue('rotated-token');
      return of(new HttpResponse({ status: 200, headers: new HttpHeaders({ 'DPoP-Nonce': 'old-nonce' }) }));
    });
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('GET', '/api/clients'), next)));
    expect(dpop.setNonce).not.toHaveBeenCalled();
  });

  it('permite consultas pero bloquea mutaciones de módulos READ_ONLY antes de HTTP', async () => {
    session.canWriteModule.and.callFake((module) => module !== 'employees');
    const next = jasmine.createSpy('next').and.returnValue(
      of(new HttpResponse({ status: 200 }))
    );

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/employees'), next
    )));
    await expectAsync(TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', '/api/employees', { fullName: 'Prueba' }), next
    )))).toBeRejectedWith(jasmine.objectContaining({
      status: 403,
      error: jasmine.objectContaining({ code: 'MODULE_READ_ONLY', module: 'employees' })
    }));

    expect(next).toHaveBeenCalledTimes(1);
  });

  it('passkey login rotates DPoP at options and preserves it at verify without sending an access token', async () => {
    const requests: HttpRequest<unknown>[] = [];
    const next: HttpHandlerFn = (request) => { requests.push(request); return of(new HttpResponse({ status: 200 })); };
    for (const path of ['options', 'verify']) {
      await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('POST', '/api/auth/passkeys/login/' + path, {}), next)));
    }
    expect(dpop.rotateKey).toHaveBeenCalledTimes(1);
    expect(refresh.refresh).not.toHaveBeenCalled();
    for (const request of requests) {
      expect(request.headers.get('DPoP')).toBe('signed-proof');
      expect(request.headers.has('Authorization')).toBeFalse();
      expect(request.withCredentials).toBeTrue();
    }
  });

  it('mantiene las mutaciones habilitadas cuando el módulo está ALLOWED', async () => {
    const next: HttpHandlerFn = () => of(new HttpResponse({ status: 200 }));
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', '/api/accounting/accounts', { code: '1100' }), next
    )));
    expect(session.canWriteModule).toHaveBeenCalledWith('accounting');
  });

  /*
   * Una escritura sin respuesta no «falló»: pudo procesarse y perderse la
   * respuesta. El mensaje lo dice y no invita a repetirla a ciegas.
   */
  it('marca como incierta una escritura sin respuesta y como error de red una lectura', async () => {
    const offline: HttpHandlerFn = () => throwError(() => new HttpErrorResponse({ status: 0 }));

    const failure = (request: HttpRequest<unknown>) => TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(request, offline)))
      .then(() => { throw new Error('debía fallar'); }, (error: unknown) => error as HttpErrorResponse);

    const writeError = await failure(new HttpRequest('POST', '/api/payments', { amount: 1 }));
    expect(writeError.error.code).toBe('OPERATION_UNCERTAIN');
    expect(writeError.error.message).toContain('no sabemos si la operación se procesó');

    const readError = await failure(new HttpRequest('GET', '/api/clients'));
    expect(readError.error.code).toBeUndefined();
    expect(readError.error.message).toContain('Revisa tu conexión');
  });

  it('preserva X-Branch-Id al reintentar una solicitud protegida después de 401', async () => {
    const requests: HttpRequest<unknown>[] = [];
    const next: HttpHandlerFn = (request) => {
      requests.push(request);
      return requests.length === 1
        ? throwError(() => new HttpErrorResponse({ status: 401 }))
        : of(new HttpResponse({ status: 200 }));
    };

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/clients'),
      next
    )));

    expect(requests.length).toBe(2);
    expect(requests[0].headers.get('X-Branch-Id')).toBe('branch-123');
    expect(requests[1].headers.get('X-Branch-Id')).toBe('branch-123');
    expect(requests[1].headers.get('Authorization')).toBe('DPoP access-token');
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
  });

  it('una contraseña o TOTP rechazados al confirmar identidad no cierran la sesión', async () => {
    session.session.and.returnValue({} as ReturnType<SessionService['session']>);
    for (const [path, code] of [
      ['/api/auth/passkeys/reauthenticate', 'PASSKEY_STRONG_AUTH_REQUIRED'],
      ['/api/auth/passkeys/reauthenticate', 'REAUTHENTICATION_FAILED'],
      ['/api/auth/passkeys/step-up/verify', 'PASSKEY_VALIDATION_FAILED']
    ]) {
      const requests: HttpRequest<unknown>[] = [];
      const next: HttpHandlerFn = (request) => {
        requests.push(request);
        return throwError(() => new HttpErrorResponse({ status: 401, url: path, error: { code, message: 'x' } }));
      };
      const failure = await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
        new HttpRequest('POST', path, {}),
        next
      ))).then(() => null, (error: unknown) => error);

      expect((failure as HttpErrorResponse).error.code).withContext(path).toBe(code);
      expect(requests.length).withContext(path).toBe(1);
    }
    expect(refresh.refresh).not.toHaveBeenCalled();
    expect(session.clear).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('una reautenticación rechazada en una operación sensible no cierra la sesión', async () => {
    session.session.and.returnValue({} as ReturnType<SessionService['session']>);
    for (const path of [
      '/api/disbursements/0b2c8f1e-1111-4222-8333-944444444444/reverse',
      '/api/cash/limits/exceptions/0b2c8f1e-1111-4222-8333-944444444444/decision',
      '/api/cash/audits',
      '/api/cash/audits/0b2c8f1e-1111-4222-8333-944444444444/resolution'
    ]) {
      const requests: HttpRequest<unknown>[] = [];
      const next: HttpHandlerFn = (request) => {
        requests.push(request);
        return throwError(() => new HttpErrorResponse({
          status: 401, url: path, error: { code: 'REAUTHENTICATION_FAILED', message: 'x' }
        }));
      };
      const failure = await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
        new HttpRequest('POST', path, {}),
        next
      ))).then(() => null, (error: unknown) => error);

      expect((failure as HttpErrorResponse).error.code).withContext(path).toBe('REAUTHENTICATION_FAILED');
      expect(requests.length).withContext(path).toBe(1);
    }
    expect(refresh.refresh).not.toHaveBeenCalled();
    expect(session.clear).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('un 401 de sesión en una operación sensible sigue refrescando como cualquier otro', async () => {
    const path = '/api/disbursements/0b2c8f1e-1111-4222-8333-944444444444/reverse';
    const requests: HttpRequest<unknown>[] = [];
    const next: HttpHandlerFn = (request) => {
      requests.push(request);
      return requests.length === 1
        ? throwError(() => new HttpErrorResponse({ status: 401, url: path, error: { code: 'TOKEN_EXPIRED' } }))
        : of(new HttpResponse({ status: 200 }));
    };
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', path, {}),
      next
    )));
    expect(requests.length).toBe(2);
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
  });

  it('un 401 de sesión en la ruta de confirmación sigue refrescando como cualquier otro', async () => {
    const requests: HttpRequest<unknown>[] = [];
    const next: HttpHandlerFn = (request) => {
      requests.push(request);
      return requests.length === 1
        ? throwError(() => new HttpErrorResponse({ status: 401, url: '/api/auth/passkeys/reauthenticate', error: { code: 'TOKEN_EXPIRED' } }))
        : of(new HttpResponse({ status: 200 }));
    };
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', '/api/auth/passkeys/reauthenticate', {}),
      next
    )));
    expect(requests.length).toBe(2);
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
  });

  it('MFA enrollment invalid code is one request, no refresh and no logout', async () => {
    session.session.and.returnValue({} as ReturnType<SessionService['session']>);
    let calls = 0;
    const next: HttpHandlerFn = () => { calls++; return throwError(() => new HttpErrorResponse({
      status: 401, url: '/api/auth/mfa/enrollment/confirm', error: { code: 'MFA_VALIDATION_FAILED' }
    })); };
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', '/api/auth/mfa/enrollment/confirm', { code: '000000' }), next
    ))).catch(() => undefined);
    expect(calls).toBe(1);
    expect(refresh.refresh).not.toHaveBeenCalled();
    expect(session.clear).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('a permission denial on a retried request does not log out the valid session', async () => {
    session.session.and.returnValue({} as ReturnType<SessionService['session']>);
    let calls = 0;
    const next: HttpHandlerFn = () => { calls++; return throwError(() => new HttpErrorResponse({
      status: calls === 1 ? 401 : 403, error: { code: calls === 1 ? 'TOKEN_EXPIRED' : 'PERMISSION_DENIED' }
    })); };
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/auth/mfa/status'), next
    ))).catch(() => undefined);
    expect(calls).toBe(2);
    expect(session.clear).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('no clasifica como inicial una ruta protegida con ruta auth dentro del query', async () => {
    let captured: HttpRequest<unknown> | undefined;
    const next: HttpHandlerFn = (request) => {
      captured = request;
      return of(new HttpResponse({ status: 200 }));
    };

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/clients?continue=/api/auth/login'),
      next
    )));

    expect(captured?.headers.get('Authorization')).toBe('DPoP access-token');
    expect(captured?.headers.get('X-Branch-Id')).toBe('branch-123');
    expect(dpop.rotateKey).not.toHaveBeenCalled();
  });

  it('envía la recuperación de contraseña sin sesión, credenciales ni redirección al acceso', async () => {
    session.accessToken.and.returnValue(null);
    for (const path of ['/api/auth/password-recovery', '/api/auth/password-recovery/verify', '/api/auth/password-recovery/complete']) {
      let captured: HttpRequest<unknown> | undefined;
      const next: HttpHandlerFn = (request) => {
        captured = request;
        return of(new HttpResponse({ status: 202 }));
      };
      await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
        new HttpRequest('POST', path, { email: 'persona@example.test' }),
        next
      )));
      expect(captured).withContext(path).toBeDefined();
      expect(captured?.headers.has('Authorization')).toBeFalse();
      expect(captured?.headers.has('DPoP')).toBeFalse();
      expect(captured?.headers.has('X-Branch-Id')).toBeFalse();
    }
    expect(router.navigate).not.toHaveBeenCalled();
    expect(session.clear).not.toHaveBeenCalled();
  });

  it('no clasifica como pública una ruta cuyo pathname solo contiene el nombre público', async () => {
    let captured: HttpRequest<unknown> | undefined;
    const next: HttpHandlerFn = (request) => {
      captured = request;
      return of(new HttpResponse({ status: 200 }));
    };

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/plans-export?source=/api/platform/config'),
      next
    )));

    expect(captured?.headers.get('Authorization')).toBe('DPoP access-token');
    expect(captured?.headers.get('X-Branch-Id')).toBe('branch-123');
  });

  it('no adjunta credenciales a una URL de otro origen con el mismo pathname', async () => {
    let captured: HttpRequest<unknown> | undefined;
    const next: HttpHandlerFn = (request) => {
      captured = request;
      return of(new HttpResponse({ status: 200 }));
    };

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', 'https://example.invalid/api/plans'),
      next
    )));

    expect(captured?.headers.has('Authorization')).toBeFalse();
    expect(captured?.headers.has('DPoP')).toBeFalse();
    expect(captured?.headers.has('X-Branch-Id')).toBeFalse();
    expect(dpop.createProof).not.toHaveBeenCalled();
  });

  it('reconoce rutas públicas e iniciales por pathname exacto aunque tengan query', async () => {
    const requests: HttpRequest<unknown>[] = [];
    const next: HttpHandlerFn = (request) => {
      requests.push(request);
      return of(new HttpResponse({ status: 200 }));
    };

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/plans?currency=DOP'),
      next
    )));
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('POST', '/api/auth/login?returnTo=/inicio', { identifier: 'demo' }),
      next
    )));

    expect(requests[0].headers.has('Authorization')).toBeFalse();
    expect(requests[0].headers.has('X-Branch-Id')).toBeFalse();
    expect(requests[1].headers.has('Authorization')).toBeFalse();
    expect(requests[1].headers.has('X-Branch-Id')).toBeFalse();
    expect(requests[1].headers.get('DPoP')).toBe('signed-proof');
    expect(dpop.rotateKey).toHaveBeenCalledTimes(1);
  });

  it('entrega respuestas protegidas dentro de la zona Angular', async () => {
    const zone = TestBed.inject(NgZone);
    let deliveredInsideAngular = false;
    const next: HttpHandlerFn = () => new Observable<HttpEvent<unknown>>(
      (subscriber) => {
        zone.runOutsideAngular(() => {
          subscriber.next(new HttpResponse({ status: 200 }));
          subscriber.complete();
        });
      }
    );

    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(
      new HttpRequest('GET', '/api/cash/daily-summary'),
      next
    ).pipe(tap(() => {
      deliveredInsideAngular = NgZone.isInAngularZone();
    }))));

    expect(deliveredInsideAngular).toBeTrue();
  });
  it('invalid proactive refresh attempts once and redirects even after session was cleared', async () => {
    session.accessTokenNeedsRefresh.and.returnValue(true);
    refresh.refresh.and.rejectWith(new HttpErrorResponse({status:401,url:'/api/auth/refresh',error:{code:'REFRESH_TOKEN_INVALID'}}));
    const next = jasmine.createSpy('next');
    await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('GET','/api/auth/sessions'),next))).catch(() => undefined);
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(router.navigate).toHaveBeenCalledWith(['/acceso']);
    expect(dpop.removeKey).toHaveBeenCalled();
  });

  for (const [path, code] of [
    ['/api/auth/passkeys/registration/verify', 'PASSKEY_VALIDATION_FAILED'],
    ['/api/auth/mfa/enrollment/start', 'REAUTHENTICATION_FAILED'],
    ['/api/auth/mfa/replacement/confirm', 'MFA_VALIDATION_FAILED']
  ]) {
    it(`rejected factor at ${path} never refreshes or destroys the principal session`, async () => {
      const next: HttpHandlerFn = () => throwError(() => new HttpErrorResponse({status:401,error:{code}}));
      await TestBed.runInInjectionContext(() => firstValueFrom(authInterceptor(new HttpRequest('POST',path,{}),next))).catch(() => undefined);
      expect(refresh.refresh).not.toHaveBeenCalled();
      expect(session.clear).not.toHaveBeenCalled();
      expect(dpop.removeKey).not.toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalled();
    });
  }

});
