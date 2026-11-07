import { SensitiveBrowserStateService, type SensitiveLease } from '../../core/sensitive-browser-state.service';
import { Injectable, computed, inject, signal } from '@angular/core';
import { SessionService } from '../../core/session.service';
import {
  FAVORITE_PREFIX,
  RECENT_PREFIX,
  addVisit,
  isFavorite,
  storageKey,
  toggleFavorite,
  type VisitableKind,
  type VisitedItem
} from './recent-items.logic';

/** Recent records and favourites can contain PII: session-bound document memory only. */
@Injectable({ providedIn: 'root' })
export class RecentItemsService {
  private readonly session = inject(SessionService);
  private readonly sensitive = inject(SensitiveBrowserStateService);
  capture(): SensitiveLease | null { return this.sensitive.capture(); }

  /**
   * Cambia con cada escritura para que las listas se recalculen.
   *
   * La señal notifica las escrituras en memoria a las vistas.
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
    this.sensitive.revision();
    const identity = this.identity();
    if (!identity) return [];
    try {
      return this.sensitive.read<VisitedItem[]>(storageKey(prefix, identity)) ?? [];
    } catch {
      return [];
    }
  }

  private write(prefix: string, items: VisitedItem[], lease: SensitiveLease | null): void {
    const identity = this.identity();
    if (!identity) return;
    try {
      this.sensitive.write(storageKey(prefix, identity), items, lease);
    } catch {
      // Sin almacenamiento se pierde la comodidad, no la funcionalidad.
    }
    this.revision.update((value) => value + 1);
  }

  /** Registra que se abrió un expediente. Lo llaman las fichas al cargar. */
  visit(input: Omit<VisitedItem, 'visitedAt'>, lease = this.capture()): void {
    if (!this.identity() || !this.sensitive.matches(lease)) return;
    this.write(
      RECENT_PREFIX,
      addVisit(this.recent(), { ...input, visitedAt: Date.now() }), lease
    );
  }

  toggleFavorite(input: Omit<VisitedItem, 'visitedAt'>, lease = this.capture()): void {
    if (!this.identity() || !this.sensitive.matches(lease)) return;
    this.write(
      FAVORITE_PREFIX,
      toggleFavorite(this.favorites(), { ...input, visitedAt: Date.now() }), lease
    );
  }

  isFavorite(kind: VisitableKind, id: string): boolean {
    return isFavorite(this.favorites(), { kind, id });
  }
}
