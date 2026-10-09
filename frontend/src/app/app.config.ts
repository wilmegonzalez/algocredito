import { HttpErrorResponse } from '@angular/common/http';
import { ToastService } from './core/toast.service';
import { apiErrorMessage, presentHttpError } from './shared/utils/ui-error';
import { registerLocaleData } from '@angular/common';
import localeEsDo from '@angular/common/locales/es-DO';
import { ApplicationConfig, inject, LOCALE_ID, provideAppInitializer, provideZoneChangeDetection } from '@angular/core';
import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { provideRouter, withPreloading } from '@angular/router';

import { routes } from './app.routes';
import { authInterceptor } from './core/auth.interceptor';
import { DpopService } from './core/dpop.service';
import { SessionService } from './core/session.service';
import { TokenRefreshService } from './core/token-refresh.service';
import { DailyWorkPreloadStrategy } from './core/route-preload.strategy';
import { BrandService } from './core/brand.service';

registerLocaleData(localeEsDo);

// El nombre de la aplicación se pide antes de pintar nada, para no enseñar
// primero el nombre por defecto y cambiarlo un instante después.
async function loadBrand(): Promise<void> {
  await inject(BrandService).load();
}

export async function restoreSession(): Promise<void> {
  const dpop = inject(DpopService);
  const refresh = inject(TokenRefreshService);
  const session = inject(SessionService);
  const toast = inject(ToastService);
  try {
    if (!await dpop.currentKey()) {
      session.clear();
      return;
    }
    await refresh.refresh();
  } catch (error: unknown) {
    if (error instanceof HttpErrorResponse && error.status === 401
      || error instanceof Error && error.message === 'DPOP_PRIVATE_KEY_MISSING') {
      session.clear();
      await dpop.removeKey().catch(() => undefined);
      toast.info('Tu sesión ha expirado. Inicia sesión nuevamente.');
    } else {
      // Un fallo transitorio no revoca la sesión ni destruye su clave DPoP.
      // Sin una respuesta válida tampoco se concede una sesión nueva.
      toast.error(apiErrorMessage(presentHttpError(error), 'No pudimos renovar la sesión. Intenta nuevamente.'));
    }
  }
}

export const appConfig: ApplicationConfig = {
  providers: [
    provideZoneChangeDetection(),
    { provide: LOCALE_ID, useValue: 'es-DO' },
    // Precarga solo las pantallas del trabajo diario, y solo con sesión
    // iniciada y permiso: ver `route-preload.logic.ts`.
    provideRouter(routes, withPreloading(DailyWorkPreloadStrategy)),
    provideHttpClient(withInterceptors([authInterceptor])),
    provideAppInitializer(loadBrand),
    provideAppInitializer(restoreSession)
  ]
};
