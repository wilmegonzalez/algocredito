import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { SessionService } from '../../core/session.service';
import { RecentItemsService } from './recent-items.service';
import { storageKey, FAVORITE_PREFIX } from './recent-items.logic';

/**
 * Sesión falsa con una señal escribible.
 *
 * Es la pieza clave de estas pruebas: permite entrar «después» de que la
 * barra lateral ya leyó las listas, que es exactamente lo que ocurre al
 * recargar la página, cuando la sesión se restaura de forma asíncrona.
 */
class SessionStub {
  readonly state = signal<unknown>(null);
  readonly session = this.state.asReadonly();
  enter(tenantId: string, userId: string): void {
    TestBed.inject(SensitiveBrowserStateService).activate({tenantId,userId,sessionId:crypto.randomUUID(),expiresAt:'2099-01-01T00:00:00Z'});
    this.state.set({
      organization: { id: tenantId },
      user: { id: userId }
    });
  }
  leave(): void { TestBed.inject(SensitiveBrowserStateService).end(); this.state.set(null); }
}

describe('RecentItemsService', () => {
  let recents: RecentItemsService;
  let session: SessionStub;

  beforeEach(() => {
    localStorage.clear();
    session = new SessionStub();
    TestBed.configureTestingModule({
      providers: [
        RecentItemsService,
        { provide: SessionService, useValue: session }
      ]
    });
    recents = TestBed.inject(RecentItemsService);
  });

  afterEach(() => localStorage.clear());

  const carmen = {
    kind: 'CLIENT' as const,
    id: 'cliente-1',
    label: 'Carmen Peralta',
    route: '/clientes/cliente-1'
  };

  it('no ofrece listas sin sesión', () => {
    expect(recents.recent()).toEqual([]);
    expect(recents.favorites()).toEqual([]);
    recents.visit(carmen);
    expect(recents.recent()).toEqual([]);
  });

  it('refleja la visita en cuanto ocurre', () => {
    session.enter('org-1', 'user-1');
    recents.visit(carmen);
    expect(recents.recent().map((item) => item.id)).toEqual(['cliente-1']);
  });

  /**
   * Este es el caso que se escapó a las pruebas de lógica pura: leer las
   * listas antes de que la sesión exista y volver a leerlas después.
   */
  it('no recupera datos sensibles persistidos por una sesión anterior', () => {
    localStorage.setItem(
      storageKey(FAVORITE_PREFIX, { tenantId: 'org-1', userId: 'user-1' }),
      JSON.stringify([{ ...carmen, visitedAt: 1000 }])
    );
    expect(recents.favorites()).toEqual([]);
    session.enter('org-1', 'user-1');
    expect(recents.favorites()).toEqual([]);
  });

  it('no enseña los favoritos de otra empresa', () => {
    session.enter('org-1', 'user-1');
    recents.toggleFavorite(carmen);
    expect(recents.isFavorite('CLIENT', 'cliente-1')).toBeTrue();
    session.enter('org-2', 'user-1');
    expect(recents.favorites()).toEqual([]);
    expect(recents.isFavorite('CLIENT', 'cliente-1')).toBeFalse();
  });

  it('no enseña los favoritos de otra persona en el mismo navegador', () => {
    session.enter('org-1', 'user-1');
    recents.toggleFavorite(carmen);
    session.enter('org-1', 'user-2');
    expect(recents.favorites()).toEqual([]);
  });

  it('alterna un favorito y lo retira', () => {
    session.enter('org-1', 'user-1');
    recents.toggleFavorite(carmen);
    expect(recents.favorites().length).toBe(1);
    recents.toggleFavorite(carmen);
    expect(recents.favorites().length).toBe(0);
  });

  it('vacía las listas al cerrar la sesión', () => {
    session.enter('org-1', 'user-1');
    recents.visit(carmen);
    session.leave();
    expect(recents.recent()).toEqual([]);
  });
});
