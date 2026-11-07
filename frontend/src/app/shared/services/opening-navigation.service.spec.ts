import {TestBed} from '@angular/core/testing';
import {SensitiveBrowserStateService} from '../../core/sensitive-browser-state.service';
import {OpeningNavigationService} from './opening-navigation.service';
const opening={clientId:'11111111-1111-4111-8111-111111111111',productId:'22222222-2222-4222-8222-222222222222',reason:'Observación privada de prueba',key:'33333333-3333-4333-8333-333333333333'};
describe('R03 opening navigation in memory',()=>{
 afterEach(()=>{history.replaceState({},'');TestBed.resetTestingModule();});
 it('preserves the navigation context and retry key while history stores only a pointer',()=>{
  const privacy=TestBed.inject(SensitiveBrowserStateService),navigation=TestBed.inject(OpeningNavigationService);
  privacy.activate({userId:'u1',tenantId:'t1',sessionId:'s1',expiresAt:'2099-01-01T00:00:00Z'});
  const state=navigation.encode(opening,opening.clientId);expect(navigation.encode(opening,opening.clientId)).toEqual(state);
  history.replaceState(state,'');expect(JSON.stringify(history.state)).not.toContain(opening.reason);expect(JSON.stringify(history.state)).not.toContain(opening.key);expect(navigation.read()).toEqual({opening,complianceReturn:opening.clientId});
  privacy.end();expect(navigation.read()).toBeNull();expect(history.state.accountOpeningToken).toBeUndefined();
 });
 it('does not import an old raw personal history payload and preserves Angular metadata',()=>{
  history.replaceState({accountOpening:opening,complianceReturn:opening.clientId,navigationId:7},'');
  const navigation=TestBed.inject(OpeningNavigationService);expect(navigation.read()).toBeNull();expect(history.state).toEqual({navigationId:7});
 });
 it('a previous identity pointer cannot restore a draft in another session',()=>{
  const privacy=TestBed.inject(SensitiveBrowserStateService),navigation=TestBed.inject(OpeningNavigationService);
  privacy.activate({userId:'u1',tenantId:'t1',sessionId:'s1',expiresAt:'2099-01-01T00:00:00Z'});const state=navigation.encode(opening);
  privacy.end();privacy.activate({userId:'u2',tenantId:'t2',sessionId:'s2',expiresAt:'2099-01-01T00:00:00Z'});history.replaceState(state,'');expect(navigation.read()).toBeNull();
 });
});
