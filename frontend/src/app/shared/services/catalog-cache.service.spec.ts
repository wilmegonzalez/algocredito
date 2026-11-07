import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';
import { TestBed } from '@angular/core/testing';
import { Subject, firstValueFrom, of } from 'rxjs';
import { CatalogCacheService } from './catalog-cache.service';
import { SessionService } from '../../core/session.service';
import { BranchSelectionService } from '../../core/branch-selection.service';

describe('CatalogCacheService', () => {
  it('una respuesta vieja no repuebla sucursales después de invalidar', async () => {
    TestBed.configureTestingModule({
      providers: [
        CatalogCacheService,
        { provide: SessionService, useValue: {
          session: () => ({ organization: { id: 'tenant-1' }, user: { id: 'user-1' } })
        } },
        { provide: BranchSelectionService, useValue: { selected: () => null } }
      ]
    });
    const cache = TestBed.inject(CatalogCacheService);
    const oldRequest = new Subject<string[]>();
    const oldValue = firstValueFrom(cache.read({
      catalog: 'branches', load: () => oldRequest
    }));

    cache.invalidate('branches');
    oldRequest.next(['Sucursal vieja']);
    oldRequest.complete();
    expect(await oldValue).toEqual(['Sucursal vieja']);

    let freshLoads = 0;
    const fresh = await firstValueFrom(cache.read({
      catalog: 'branches',
      load: () => {
        freshLoads += 1;
        return of(['Sucursal nueva']);
      }
    }));
    expect(fresh).toEqual(['Sucursal nueva']);
    expect(freshLoads).toBe(1);
  });
  it('el cierre de sesión descarta catálogos y una respuesta tardía no los recrea', async () => {
    TestBed.configureTestingModule({providers: [
      {provide: SessionService, useValue: {session: () => ({organization: {id: 't1'}, user: {id: 'u1'}})}},
      {provide: BranchSelectionService, useValue: {selected: () => null}}
    ]});
    const privacy = TestBed.inject(SensitiveBrowserStateService);
    privacy.activate({tenantId: 't1', userId: 'u1', sessionId: 's1', expiresAt: '2099-01-01T00:00:00Z'});
    const cache = TestBed.inject(CatalogCacheService), pending = new Subject<string[]>();
    const result = firstValueFrom(cache.read({catalog: 'branches', load: () => pending}));
    privacy.end();pending.next(['Dato anterior']);pending.complete();await result;
    const load = jasmine.createSpy().and.returnValue(of(['Dato nuevo']));
    expect(await firstValueFrom(cache.read({catalog: 'branches', load}))).toEqual(['Dato nuevo']);
    expect(load).toHaveBeenCalledTimes(1);
  });

});
