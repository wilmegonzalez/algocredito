import {
  HttpContextToken,
  HttpErrorResponse,
  HttpEvent,
  HttpHandlerFn,
  HttpInterceptorFn,
  HttpRequest
} from '@angular/common/http';
import { inject, NgZone } from '@angular/core';
import { Router } from '@angular/router';
import {
  catchError,
  from,
  Observable,
  switchMap,
  tap,
  throwError,
  TimeoutError,
  timeout
} from 'rxjs';
import { DpopService } from './dpop.service';
import { SessionService } from './session.service';
import { TokenRefreshService } from './token-refresh.service';
import { presentHttpError } from '../shared/utils/ui-error';
import { BranchSelectionService } from './branch-selection.service';
import { environment } from '../../environments/environment';
import { moduloDeApiPath } from './plan-modules';

const DPOP_RETRIED = new HttpContextToken<boolean>(() => false);
const INITIAL_SESSION_PATHS = [
  '/auth/login',
  '/auth/passkeys/login/options',
  '/auth/passkeys/login/verify',
  '/auth/register',
  '/auth/bootstrap',
  '/auth/select-organization',
  '/auth/mfa/preauth/setup',
  '/auth/mfa/preauth/verify'
];
/*
 * Sin sesión, credenciales ni DPoP. La recuperación de contraseña la usa quien
 * no puede iniciar sesión: tratarla como ruta protegida no enviaba la petición
 * (ACCESS_TOKEN_MISSING) y devolvía al usuario a la pantalla de acceso.
 */
const PUBLIC_PATHS = [
  '/platform/config', '/plans',
  '/auth/password-recovery', '/auth/password-recovery/verify', '/auth/password-recovery/complete'
];
/** Confirmaciones de identidad que pueden rechazar una credencial con 401. */
const REJECTED_CREDENTIAL_CODES: Record<string, readonly string[]> = {
  '/auth/passkeys/reauthenticate': ['PASSKEY_STRONG_AUTH_REQUIRED', 'REAUTHENTICATION_FAILED'],
  '/auth/passkeys/step-up/verify': ['PASSKEY_VALIDATION_FAILED']
};

/**
 * Operaciones que reautentican con la verificación de MFA para acciones
 * sensibles (contraseña y, con MFA, TOTP) dentro de la propia petición. Su
 * `REAUTHENTICATION_FAILED` es una credencial mal escrita, no una sesión
 * caducada: refrescar y repetir solo gastaba otro intento y cerraba la sesión.
 */
const SENSITIVE_ACTION_PATHS: readonly RegExp[] = [
  /^\/disbursements\/[^/]+\/reverse$/,
  /^\/cash\/limits\/exceptions\/[^/]+\/decision$/,
  /^\/cash\/audits$/,
  /^\/cash\/audits\/[^/]+\/resolution$/
];

function isSensitiveActionPath(path: string): boolean {
  const base = normalizedPathname(apiUrl(''));
  const prefix = base === '/' ? '' : base;
  if (!path.startsWith(`${prefix}/`)) return false;
  const relative = path.slice(prefix.length);
  return SENSITIVE_ACTION_PATHS.some((pattern) => pattern.test(relative));
}

function isRejectedCredential(error: unknown, requestUrl: string): boolean {
  if (!(error instanceof HttpErrorResponse) || error.status !== 401) return false;
  const path = normalizedPathname(normalizedUrl(requestUrl));
  const code = error.error?.code;
  if (code === 'REAUTHENTICATION_FAILED' && isSensitiveActionPath(path)) return true;
  if (path.startsWith(normalizedPathname(apiUrl('/auth/mfa/')) + '/')) {
    return ['MFA_VALIDATION_FAILED', 'REAUTHENTICATION_FAILED', 'MFA_PREAUTH_INVALID'].includes(code);
  }
  if (matchesApiPath(requestUrl, ['/auth/passkeys/registration/verify'])) {
    return code === 'PASSKEY_VALIDATION_FAILED';
  }
  return Object.entries(REJECTED_CREDENTIAL_CODES).some(([candidate, codes]) =>
    path === normalizedPathname(apiUrl(candidate)) && codes.includes(code));
}

function invalidLocalSession(error: unknown): boolean {
  return error instanceof HttpErrorResponse && error.status === 401
    || error instanceof Error && ['DPOP_PRIVATE_KEY_MISSING', 'ACCESS_TOKEN_MISSING'].includes(error.message);
}

function normalizedUrl(url: string): URL {
  return new URL(url, window.location.origin);
}

function normalizedPathname(url: URL): string {
  const pathname = url.pathname;
  return pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
}

function apiUrl(path: string): URL {
  return normalizedUrl(`${environment.apiUrl}${path}`);
}

function isApiRequest(url: string): boolean {
  const candidate = normalizedUrl(url);
  const base = normalizedUrl(environment.apiUrl);
  const basePath = normalizedPathname(base);
  const candidatePath = normalizedPathname(candidate);
  return candidate.origin === base.origin
    && (candidatePath === basePath || candidatePath.startsWith(`${basePath}/`));
}

function matchesApiPath(url: string, paths: readonly string[]): boolean {
  const candidate = normalizedUrl(url);
  return paths.some((path) => {
    const expected = apiUrl(path);
    return candidate.origin === expected.origin
      && normalizedPathname(candidate) === normalizedPathname(expected);
  });
}

function isInitialSessionRequest(url: string): boolean {
  return matchesApiPath(url, INITIAL_SESSION_PATHS);
}

function isPublicRequest(url: string): boolean {
  return matchesApiPath(url, PUBLIC_PATHS);
}

function prepareInitialRequest(
  request: HttpRequest<unknown>,
  dpop: DpopService
): Promise<HttpRequest<unknown>> {
  return (async () => {
    const startsCredentialsFlow = matchesApiPath(request.url, [
      '/auth/login',
      '/auth/passkeys/login/options',
      '/auth/register',
      '/auth/bootstrap'
    ]);
    const includesDeviceDescription =
      startsCredentialsFlow
      || matchesApiPath(request.url, ['/auth/select-organization']);

    if (startsCredentialsFlow) {
      await dpop.rotateKey();
    }
    const publicJwk = await dpop.publicJwk();
    const body = {
      ...(typeof request.body === 'object' && request.body !== null ? request.body : {}),
      dpopPublicJwk: publicJwk,
      ...(includesDeviceDescription ? { deviceName: dpop.deviceName() } : {})
    };
    const proof = await dpop.createProof({
      method: request.method,
      url: request.urlWithParams,
      includeNonce: false
    });
    return request.clone({
      body,
      withCredentials: true,
      setHeaders: { DPoP: proof }
    });
  })();
}

async function prepareProtectedRequest(
  request: HttpRequest<unknown>,
  session: SessionService,
  refresh: TokenRefreshService,
  dpop: DpopService
): Promise<HttpRequest<unknown>> {
  if (!session.accessToken() || session.accessTokenNeedsRefresh()) {
    await refresh.refresh();
  }
  const accessToken = session.accessToken();
  if (!accessToken) throw new Error('ACCESS_TOKEN_MISSING');
  const proof = await dpop.createProof({
    method: request.method,
    url: request.urlWithParams,
    accessToken
  });
  return request.clone({
    withCredentials: true,
    setHeaders: {
      Authorization: `DPoP ${accessToken}`,
      DPoP: proof
    }
  });
}

/**
 * Tope de espera por petición.
 *
 * Una lectura que no llega en 20 s no va a llegar. Una escritura espera más
 * que el propio servidor (30 s de `requestTimeout`): si el servidor la
 * corta, la respuesta que llega es la suya —con su código— y no una
 * suposición del navegador. Cortarla antes desde aquí dejaba un pago en
 * estado desconocido con un mensaje que invitaba a repetirlo.
 */
const READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 35_000;

function isReadMethod(method: string): boolean {
  return ['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase());
}

/** Una respuesta de un token ya rotado traería el nonce anterior. */
function belongsToCurrentToken(request: HttpRequest<unknown>, session: SessionService): boolean {
  const sent = request.headers.get('Authorization');
  return !sent || sent === `DPoP ${session.accessToken()}`;
}

function isStaleNonce(error: unknown): error is HttpErrorResponse {
  return error instanceof HttpErrorResponse
    && error.status === 401
    && error.error?.code === 'DPOP_NONCE_MISMATCH'
    && Boolean(error.headers.get('DPoP-Nonce'));
}

function send(
  request: HttpRequest<unknown>,
  next: HttpHandlerFn,
  dpop: DpopService,
  session: SessionService
): Observable<HttpEvent<unknown>> {
  return next(request).pipe(
    tap((event) => {
      if ('headers' in event && belongsToCurrentToken(request, session)) {
        void dpop.setNonce(event.headers.get('DPoP-Nonce'));
      }
    }),
    timeout(isReadMethod(request.method) ? READ_TIMEOUT_MS :
      /\/api\/subscription\/billing\/(?:plan|charge-first)$/.test(request.url)?150_000:WRITE_TIMEOUT_MS)
  );
}

/**
 * Sin respuesta a una escritura no se sabe si se procesó: la red pudo
 * perder la respuesta y no la petición. No se afirma «falló», y se pide
 * comprobar antes de repetir. Un pago repetido con la misma clave de
 * idempotencia no se duplica, pero otras operaciones no tienen esa red.
 */
const OPERATION_UNCERTAIN_MESSAGE = 'No recibimos respuesta del servidor y no sabemos si la operación se procesó. '
  + 'Comprueba el estado antes de repetirla.';

function uncertainWriteError(status: number): HttpErrorResponse {
  return new HttpErrorResponse({
    status,
    error: { code: 'OPERATION_UNCERTAIN', message: OPERATION_UNCERTAIN_MESSAGE }
  });
}

function deliverInsideAngular<T>(
  source: Observable<T>,
  zone: NgZone
): Observable<T> {
  return new Observable<T>((subscriber) => source.subscribe({
    next: (value) => zone.run(() => subscriber.next(value)),
    error: (error: unknown) => zone.run(() => subscriber.error(error)),
    complete: () => zone.run(() => subscriber.complete())
  }));
}

export const authInterceptor: HttpInterceptorFn = (request, next) => {
  const session = inject(SessionService);
  const dpop = inject(DpopService);
  const refresh = inject(TokenRefreshService);
  const router = inject(Router);
  const branches = inject(BranchSelectionService);
  const zone = inject(NgZone);

  // Nunca adjuntar credenciales, DPoP ni contexto de sucursal a destinos que
  // no pertenezcan a la API configurada.
  if (!isApiRequest(request.url)) return next(request);

  // Prevención UX central y fail-closed. El backend conserva su enforcement:
  // esto evita que un formulario abierto antes de cambiar el entitlement
  // llegue a disparar una mutación de un módulo ya bloqueado.
  const readMethod = isReadMethod(request.method);
  const requestModule = moduloDeApiPath(normalizedUrl(request.url).pathname);
  if (!readMethod && requestModule && !session.canWriteModule(requestModule)) {
    return throwError(() => new HttpErrorResponse({
      status: 403,
      error: {
        code: 'MODULE_READ_ONLY',
        message: session.moduleWriteMessage(requestModule),
        module: requestModule
      }
    }));
  }

  const isInitial = isInitialSessionRequest(request.url);
  const isPublic = isPublicRequest(request.url);

  if (isPublic) {
    return deliverInsideAngular(
      send(request.clone({ withCredentials: true }), next, dpop, session),
      zone
    );
  }

  const branchHeader = branches.headerValue();
  const scopedRequest = !isInitial && branchHeader
    ? request.clone({ setHeaders: { 'X-Branch-Id': branchHeader } })
    : request;
  const prepared = isInitial
    ? prepareInitialRequest(scopedRequest, dpop)
    : prepareProtectedRequest(scopedRequest, session, refresh, dpop);

  let sentAccessToken: string | undefined;
  const protectedRequest = from(prepared).pipe(
    switchMap((authenticatedRequest) => {
      sentAccessToken = authenticatedRequest.headers.get('Authorization')?.replace(/^DPoP /, '') ?? undefined;
      return send(authenticatedRequest, next, dpop, session);
    }),
    /*
     * Otra pestaña renovó la sesión y el nonce de esta quedó atrás. El servidor
     * rechazó la prueba antes de procesar la petición y devolvió el vigente, así
     * que basta con firmarla de nuevo, una vez. Renovar aquí rotaría el nonce de
     * las demás pestañas, que renovarían a su vez hasta agotar el límite.
     */
    catchError((error: unknown) => {
      if (isInitial || !isStaleNonce(error)) return throwError(() => error);
      const store = sentAccessToken === session.accessToken()
        ? dpop.setNonce(error.headers.get('DPoP-Nonce'))
        : Promise.resolve();
      return from(store).pipe(
        switchMap(() => prepareProtectedRequest(scopedRequest, session, refresh, dpop)),
        switchMap((retryRequest) => {
          sentAccessToken = retryRequest.headers.get('Authorization')?.replace(/^DPoP /, '') ?? undefined;
          return send(retryRequest, next, dpop, session);
        })
      );
    }),
    catchError((error: unknown) => {
      if (error instanceof TimeoutError) {
        return throwError(() => readMethod
          ? new HttpErrorResponse({
              status: 504,
              error: { message: 'El servidor tardó demasiado en responder. Intenta nuevamente.' }
            })
          : uncertainWriteError(504));
      }
      if (!readMethod && error instanceof HttpErrorResponse && error.status === 0) {
        return throwError(() => uncertainWriteError(0));
      }

      /*
       * Un 401 de una confirmación de identidad (contraseña, TOTP o passkey
       * rechazados) dice que la credencial no es correcta, no que la sesión
       * caducó. Tratarlo como sesión caducada refrescaba, repetía el intento
       * fallido y expulsaba al usuario por un error al teclear.
       */
      if (isRejectedCredential(error, request.url)) {
        return throwError(() => presentHttpError(error));
      }

      const canRetry = !isInitial
        && error instanceof HttpErrorResponse
        && error.status === 401
        && !(error.url && matchesApiPath(error.url, ['/auth/refresh']))
        && !request.context.get(DPOP_RETRIED);
      if (canRetry) {
        return from(refresh.refresh(sentAccessToken)).pipe(
          switchMap(() => from(prepareProtectedRequest(
            scopedRequest.clone({
              context: scopedRequest.context.set(DPOP_RETRIED, true)
            }),
            session,
            refresh,
            dpop
          ))),
          switchMap((retryRequest) => send(retryRequest, next, dpop, session)),
          catchError((retryError) => {
            if (invalidLocalSession(retryError) && !isStaleNonce(retryError) && !isRejectedCredential(retryError, request.url)) {
              session.clear();
              void dpop.removeKey();
              void router.navigate(['/acceso']);
            }
            return throwError(() => presentHttpError(retryError));
          })
        );
      }

      if (!isInitial && error instanceof HttpErrorResponse && error.status === 401) {
        if (session.session()) session.clear();
        void dpop.removeKey();
        void router.navigate(['/acceso']);
      }
      if (
        error instanceof Error
        && (
          error.message === 'DPOP_PRIVATE_KEY_MISSING'
          || error.message === 'ACCESS_TOKEN_MISSING'
        )
      ) {
        session.clear();
        void dpop.removeKey();
        void router.navigate(['/acceso']);
      }
      if (
        error instanceof HttpErrorResponse
        && error.status === 403
        && error.error?.code === 'PASSWORD_CHANGE_REQUIRED'
      ) {
        session.markPasswordChangeRequired();
        void router.navigate(['/cambiar-clave']);
      }
      if (
        error instanceof HttpErrorResponse
        && error.status === 402
        && error.error?.code === 'SUBSCRIPTION_READ_ONLY'
      ) {
        session.markSubscriptionReadOnly(error.error.subscription);
      }
      return throwError(() => presentHttpError(error));
    })
  );
  return deliverInsideAngular(protectedRequest, zone);
};
