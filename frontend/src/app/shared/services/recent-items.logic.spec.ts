import {
  FAVORITE_LIMIT,
  RECENT_LIMIT,
  addVisit,
  isFavorite,
  parseItems,
  storageKey,
  toggleFavorite,
  usableItems,
  type VisitedItem
} from './recent-items.logic';

function item(id: string, kind: VisitedItem['kind'] = 'CLIENT'): VisitedItem {
  return {
    kind,
    id,
    label: `Registro ${id}`,
    route: `/clientes/${id}`,
    visitedAt: 1_000
  };
}

describe('recent-items.logic', () => {
  it('separa las listas por empresa y por usuario', () => {
    const first = storageKey('p', { tenantId: 'org-1', userId: 'user-1' });
    const second = storageKey('p', { tenantId: 'org-2', userId: 'user-1' });
    const third = storageKey('p', { tenantId: 'org-1', userId: 'user-2' });
    expect(first).not.toBe(second);
    expect(first).not.toBe(third);
  });

  it('sube al primer puesto lo ya visitado en vez de duplicarlo', () => {
    const list = addVisit([item('a'), item('b')], {
      ...item('b'),
      visitedAt: 2_000
    });
    expect(list.length).toBe(2);
    expect(list[0].id).toBe('b');
    expect(list[0].visitedAt).toBe(2_000);
  });

  it('distingue un cliente de un préstamo con el mismo identificador', () => {
    const list = addVisit([item('a', 'CLIENT')], item('a', 'LOAN'));
    expect(list.length).toBe(2);
  });

  it('respeta el tope de recientes', () => {
    let list: VisitedItem[] = [];
    for (let index = 0; index < RECENT_LIMIT + 5; index += 1) {
      list = addVisit(list, item(`id-${index}`));
    }
    expect(list.length).toBe(RECENT_LIMIT);
    expect(list[0].id).toBe(`id-${RECENT_LIMIT + 4}`);
  });

  it('alterna favoritos y responde si algo está fijado', () => {
    const added = toggleFavorite([], item('a'));
    expect(isFavorite(added, { kind: 'CLIENT', id: 'a' })).toBeTrue();
    const removed = toggleFavorite(added, item('a'));
    expect(removed.length).toBe(0);
  });

  it('respeta el tope de favoritos', () => {
    let list: VisitedItem[] = [];
    for (let index = 0; index < FAVORITE_LIMIT + 3; index += 1) {
      list = toggleFavorite(list, item(`id-${index}`));
    }
    expect(list.length).toBe(FAVORITE_LIMIT);
  });

  it('descarta entradas que producirían un enlace roto', () => {
    const kept = usableItems([
      item('a'),
      { kind: 'CLIENT', id: 'b', label: '', route: '/x', visitedAt: 1 },
      { kind: 'CLIENT', id: 'c', label: 'C', visitedAt: 1 },
      null,
      'texto'
    ]);
    expect(kept.length).toBe(1);
    expect(kept[0].id).toBe('a');
  });

  it('trata una lista ilegible como vacía en vez de romper la navegación', () => {
    expect(parseItems('{no es json')).toEqual([]);
    expect(parseItems(null)).toEqual([]);
    expect(parseItems('{"kind":"CLIENT"}')).toEqual([]);
  });
});
