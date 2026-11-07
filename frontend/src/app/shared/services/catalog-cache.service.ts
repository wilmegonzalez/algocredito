import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { Injectable, inject } from '@angular/core';
import { Observable, of, shareReplay, tap } from 'rxjs';
import { SessionService } from '../../core/session.service';
import { BranchSelectionService } from '../../core/branch-selection.service';
import {
  CATALOG_TTL_MS,
  catalogKey,
  isCacheable,
  isFresh,
  keysToInvalidate,
  type CacheableCatalog,
  type CatalogEntry
} from './catalog-cache.logic';

/**
 * Caché en memoria para catálogos.
 *
 * Solo catálogos: la lista de `catalog-cache.logic.ts` es cerrada y pedirle
 * cualquier otra cosa lanza un error en lugar de degradar en silencio.
 *
 * Vive en memoria y muere con la pestaña. No se lleva a `localStorage` a
 * propósito: un catálogo persistido sobreviviría al cierre de sesión y
 * podría enseñarse a quien entre después.
 */
@Injectable({ providedIn: 'root' })
export class CatalogCacheService {
  private readonly session = inject(SessionService);
  private readonly branches = inject(BranchSelectionService);

  private readonly entries = new Map<string, CatalogEntry<unknown>>();
  /** Peticiones en vuelo: dos pantallas que arrancan a la vez piden una vez. */
  private readonly inFlight = new Map<string, Observable<unknown>>();
  /**
   * Versión por catálogo. Impide que una petición iniciada antes de un alta
   * vuelva a guardar en caché la lista vieja cuando responde después de la
   * invalidación.
   */
  private readonly revisions = new Map<CacheableCatalog, number>();
  private scope = '';
  private epoch = 0;
  constructor() { inject(SensitiveBrowserStateService).onClear(() => this.clear()); }

  /**
   * Devuelve el catálogo desde la caché o lo pide una sola vez.
   *
   * @param load Petición real. Se ejecuta solo si no hay copia fresca.
   */
  read<T>(input: {
    catalog: CacheableCatalog;
    params?: Record<string, string | number | boolean | null | undefined>;
    load: () => Observable<T>;
    ttlMs?: number;
  }): Observable<T> {
    if (!isCacheable(input.catalog)) {
      throw new Error(`El catálogo ${input.catalog} no se puede cachear.`);
    }
    this.dropOnSessionChange();
    const key = catalogKey({
      catalog: input.catalog,
      tenantId: this.tenantId(),
      branchScope: this.branchScope(),
      params: input.params
    });
    const cached = this.entries.get(key);
    if (cached && isFresh(cached, Date.now(), input.ttlMs ?? CATALOG_TTL_MS)) {
      return of(cached.value as T);
    }
    const pending = this.inFlight.get(key);
    if (pending) return pending as Observable<T>;

    const revision = this.revisions.get(input.catalog) ?? 0;
    const epoch = this.epoch;
    const request = input.load().pipe(
      tap((value) => {
        if (this.epoch === epoch && (this.revisions.get(input.catalog) ?? 0) === revision) {
          this.entries.set(key, { value, storedAt: Date.now() });
        }
        if (this.inFlight.get(key) === request) this.inFlight.delete(key);
      }),
      shareReplay({ bufferSize: 1, refCount: false })
    );
    this.inFlight.set(key, request);
    // Un fallo no debe dejar la petición atascada en el mapa: sin esto, un
    // error de red congelaría el catálogo hasta recargar la página.
    request.subscribe({
      error: () => {
        if (this.inFlight.get(key) === request) this.inFlight.delete(key);
      }
    });
    return request;
  }

  /**
   * Descarta un catálogo tras modificarlo.
   *
   * Se llama al crear, editar o desactivar: la siguiente pantalla debe ver
   * el cambio, no la copia anterior.
   */
  invalidate(catalog: CacheableCatalog): void {
    this.revisions.set(catalog, (this.revisions.get(catalog) ?? 0) + 1);
    for (const key of keysToInvalidate([...this.entries.keys()], catalog)) {
      this.entries.delete(key);
    }
    for (const key of keysToInvalidate([...this.inFlight.keys()], catalog)) {
      this.inFlight.delete(key);
    }
  }

  clear(): void {
    this.epoch++;
    this.entries.clear();
    this.inFlight.clear();
    this.revisions.clear();
  }

  private tenantId(): string {
    return this.session.session()?.organization?.id ?? 'sin-sesion';
  }

  private branchScope(): string {
    return this.branches.selected() ?? 'ALL';
  }

  /**
   * Vacía todo al cambiar de sesión o de empresa.
   *
   * Sin esto, quien entre después en el mismo navegador podría ver los
   * catálogos de la sesión anterior.
   */
  private dropOnSessionChange(): void {
    const current = `${this.tenantId()}:${this.session.session()?.user?.id ?? ''}`;
    if (current === this.scope) return;
    this.scope = current;
    this.clear();
  }
}
