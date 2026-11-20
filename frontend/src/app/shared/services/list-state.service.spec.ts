import { TestBed } from '@angular/core/testing';
import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { ListStateService, pickListState } from './list-state.service';

describe('ListStateService', () => {
  let lists: ListStateService;
  let sensitive: SensitiveBrowserStateService;
  const enter = (tenantId = 't1', userId = 'u1', sessionId = 's1') => sensitive.activate({
    tenantId, userId, sessionId, expiresAt: '2099-01-01T00:00:00Z'
  });

  beforeEach(() => {
    TestBed.configureTestingModule({});
    lists = TestBed.inject(ListStateService);
    sensitive = TestBed.inject(SensitiveBrowserStateService);
  });

  afterEach(() => sensitive.end(false));

  it('recuerda el estado de un listado durante la sesión', () => {
    enter();
    lists.remember('clients', { search: 'Ana', page: 3 });
    expect(lists.restore('clients')).toEqual({ search: 'Ana', page: 3 });
    expect(lists.restore('loans')).toBeNull();
  });

  it('sin sesión no guarda ni devuelve nada', () => {
    lists.remember('clients', { search: 'Ana' });
    expect(lists.restore('clients')).toBeNull();
  });

  for (const [dimension, tenantId, userId, sessionId] of [
    ['empresa', 't2', 'u1', 's1'], ['usuario', 't1', 'u2', 's1'], ['sesión', 't1', 'u1', 's2']
  ]) {
    it(`descarta el estado al cambiar de ${dimension}`, () => {
      enter();
      lists.remember('clients', { search: 'Ana' });
      enter(tenantId, userId, sessionId);
      expect(lists.restore('clients')).toBeNull();
    });
  }

  it('no escribe nada en el almacenamiento del navegador', () => {
    enter();
    lists.remember('clients', { search: 'Ana Pérez 00112345678' });
    const stored = [localStorage, sessionStorage].flatMap(storage =>
      Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index) ?? '') ?? ''));
    expect(stored.some(value => value.includes('Ana Pérez'))).toBeFalse();
  });

  it('solo copia campos esperados con su tipo', () => {
    const defaults = { search: '', page: 1, archived: false };
    expect(pickListState(defaults, { search: 'x', page: '2' as unknown as number, archived: true }))
      .toEqual({ search: 'x', page: 1, archived: true });
    expect(pickListState(defaults, { injected: 'x' } as Partial<typeof defaults>)).toEqual(defaults);
    expect(pickListState(defaults, null)).toEqual(defaults);
  });
});
