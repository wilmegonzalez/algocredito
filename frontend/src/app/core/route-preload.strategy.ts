import { Injectable, inject } from '@angular/core';
import { EMPTY, Observable, timer } from 'rxjs';
import { mergeMap } from 'rxjs/operators';
import type { PreloadingStrategy, Route } from '@angular/router';
import { SessionService } from './session.service';
import { shouldPreload } from './route-preload.logic';

/**
 * Precarga en segundo plano las pantallas del trabajo diario.
 *
 * Espera unos segundos: mientras la primera pantalla todavía pide sus
 * datos, competir por el ancho de banda la haría más lenta, que es lo
 * contrario de lo que se busca.
 */
@Injectable({ providedIn: 'root' })
export class DailyWorkPreloadStrategy implements PreloadingStrategy {
  private readonly session = inject(SessionService);

  preload(route: Route, load: () => Observable<unknown>): Observable<unknown> {
    const allowed = shouldPreload({
      path: route.path,
      authenticated: Boolean(this.session.session()),
      hasPermission: (permission) => this.session.hasPermission(permission)
    });
    if (!allowed) return EMPTY;
    return timer(4000).pipe(mergeMap(() => load()));
  }
}
