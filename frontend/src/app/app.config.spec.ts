import {HttpErrorResponse} from '@angular/common/http';
import {TestBed} from '@angular/core/testing';
import {ToastService} from './core/toast.service';
import {restoreSession} from './app.config';
import {DpopService} from './core/dpop.service';
import {SessionService} from './core/session.service';
import {TokenRefreshService} from './core/token-refresh.service';

describe('startup session restoration',()=> {
  let dpop:jasmine.SpyObj<DpopService>;
  let session:jasmine.SpyObj<SessionService>;
  let refresh:jasmine.SpyObj<TokenRefreshService>;
  beforeEach(()=> {
    dpop=jasmine.createSpyObj('DpopService',['currentKey','removeKey']);
    dpop.currentKey.and.resolveTo({} as Awaited<ReturnType<DpopService['currentKey']>>);
    dpop.removeKey.and.resolveTo();
    session=jasmine.createSpyObj('SessionService',['clear']);
    refresh=jasmine.createSpyObj('TokenRefreshService',['refresh']);
    TestBed.configureTestingModule({providers:[{provide:DpopService,useValue:dpop},{provide:SessionService,useValue:session},{provide:TokenRefreshService,useValue:refresh},{provide:ToastService,useValue:jasmine.createSpyObj('ToastService',['info','error'])}]});
  });
  for(const status of [429,503]) {
    it(`startup HTTP ${status} preserves device key and primary session without automatic retry`,async()=> {
      refresh.refresh.and.rejectWith(new HttpErrorResponse({status}));
      await TestBed.runInInjectionContext(()=>restoreSession());
      expect(dpop.removeKey).not.toHaveBeenCalled();
      expect(session.clear).not.toHaveBeenCalled();
      expect(refresh.refresh).toHaveBeenCalledTimes(1);
    });
  }
  it('startup invalid refresh clears principal state and device key once',async()=> {
    refresh.refresh.and.rejectWith(new HttpErrorResponse({status:401}));
    await TestBed.runInInjectionContext(()=>restoreSession());
    expect(dpop.removeKey).toHaveBeenCalledTimes(1);
    expect(session.clear).toHaveBeenCalledTimes(1);
    expect(refresh.refresh).toHaveBeenCalledTimes(1);
  });
});
