import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '../../core/session.service';
import {
  FAVORITE_PREFIX,
  RECENT_PREFIX,
  addVisit,
  isFavorite,
  parseItems,
  storageKey,
  toggleFavorite,
  type VisitableKind,
  type VisitedItem
} from './recent-items.logic';

/**
 * Recientes y favoritos de quien usa la aplicación.
 *
 * Guarda en `localStorage`, siempre bajo una clave con empresa y usuario.
 * Las reglas —orden, tope, qué es utilizable— viven en
 * `recent-items.logic.ts` y se prueban sin navegador.
 *
 * `localStorage` es la única fuente: las listas se leen de ahí cada vez que
 * cambia la sesión o se escribe algo. No se guarda una copia en señales
 * aparte porque mantener dos copias sincronizadas es justo el problema que
 * este servicio no necesita tener.
 */
@Injectable({ providedIn: 'root' })
export class RecentItemsService {
  private readonly session = inject(SessionService);

  /**
   * Cambia con cada escritura para que las listas se recalculen.
   *
   * `localStorage` no avisa de sus propios cambios, así que hace falta una
   * señal que sí lo haga.
   */
  private readonly revision = signal(0);

  readonly recent = computed<VisitedItem[]>(() => this.load(RECENT_PREFIX));
  readonly favorites = computed<VisitedItem[]>(
    () => this.load(FAVORITE_PREFIX)
  );

  private identity(): { tenantId: string; userId: string } | null {
    const current = this.session.session();
    if (!current?.organization?.id || !current?.user?.id) return null;
    return { tenantId: current.organization.id, userId: current.user.id };
  }

  /**
   * Lee una lista.
   *
   * Depende de la sesión y de `revision`, así que la barra lateral se
   * actualiza sola al entrar, al cambiar de empresa y al fijar un favorito.
   * Sin sesión devuelve vacío: sin saber de quién es la sesión, no hay lista
   * que enseñar.
   */
  private load(prefix: string): VisitedItem[] {
    this.revision();
    const identity = this.identity();
    if (!identity) return [];
    try {
      return parseItems(localStorage.getItem(storageKey(prefix, identity)));
    } catch {
      return [];
    }
  }

  private write(prefix: string, items: VisitedItem[]): void {
    const identity = this.identity();
    if (!identity) return;
    try {
      localStorage.setItem(
        storageKey(prefix, identity), JSON.stringify(items)
      );
    } catch {
      // Sin almacenamiento se pierde la comodidad, no la funcionalidad.
    }
    this.revision.update((value) => value + 1);
  }

  /** Registra que se abrió un expediente. Lo llaman las fichas al cargar. */
  visit(input: Omit<VisitedItem, 'visitedAt'>): void {
    if (!this.identity()) return;
    this.write(
      RECENT_PREFIX,
      addVisit(this.recent(), { ...input, visitedAt: Date.now() })
    );
  }

  toggleFavorite(input: Omit<VisitedItem, 'visitedAt'>): void {
    if (!this.identity()) return;
    this.write(
      FAVORITE_PREFIX,
      toggleFavorite(this.favorites(), { ...input, visitedAt: Date.now() })
    );
  }

  isFavorite(kind: VisitableKind, id: string): boolean {
    return isFavorite(this.favorites(), { kind, id });
  }
}
