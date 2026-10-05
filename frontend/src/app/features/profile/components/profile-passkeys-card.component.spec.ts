import { TestBed } from '@angular/core/testing';
import { of,throwError } from 'rxjs';
import { Router } from '@angular/router';
import { ProfilePasskeysCardComponent } from './profile-passkeys-card.component';
import { PasskeysApiService,type PasskeySummary } from '../../auth/data-access/passkeys-api.service';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';

describe('ProfilePasskeysCardComponent',()=> {
  const passkey: PasskeySummary={id:'key',name:'Teléfono',createdAt:'2026-10-05T00:00:00Z',lastUsedAt:null,backupEligible:true,backupState:false};
  let api: jasmine.SpyObj<PasskeysApiService>;
  beforeEach(()=> {
    api=jasmine.createSpyObj('PasskeysApiService',['supported','list','reauthenticate','reauthenticateWithPasskey','register','rename','revoke']);
    api.supported.and.returnValue(true);api.list.and.returnValue(of({maximum:4,passkeys:[{...passkey}]}));
    api.register.and.resolveTo();api.rename.and.returnValue(of({}));api.reauthenticate.and.returnValue(of({}));api.reauthenticateWithPasskey.and.resolveTo();
    TestBed.configureTestingModule({imports:[ProfilePasskeysCardComponent],providers:[{provide:PasskeysApiService,useValue:api},
      {provide:SessionService,useValue:{clear:jasmine.createSpy()}},{provide:Router,useValue:{navigateByUrl:jasmine.createSpy().and.resolveTo(true)}},
      {provide:ConfirmationService,useValue:{ask:jasmine.createSpy().and.resolveTo(false)}}]});
  });
  async function mount(){const fixture=TestBed.createComponent(ProfilePasskeysCardComponent);fixture.detectChanges();await fixture.whenStable();fixture.detectChanges();return fixture;}
  it('shows names and backup metadata without claiming a synchronization provider',async()=> {
    const fixture=await mount();expect(fixture.nativeElement.textContent).toContain('1 de 4');
    expect(fixture.nativeElement.textContent).toContain('respaldo no confirmado');
    expect(fixture.nativeElement.textContent).not.toContain('iCloud');
  });
  it('hides enrollment once backend maximum is reached',async()=> {
    api.list.and.returnValue(of({maximum:4,passkeys:Array.from({length:4},(_,i)=>({...passkey,id:String(i)}))}));
    const fixture=await mount();expect(fixture.nativeElement.textContent).not.toContain('Agregar passkey');
  });
  it('clears password and TOTP after reauthentication and finishes loading',async()=> {
    const fixture=await mount(),page=fixture.componentInstance;page.password='throwaway';page.code='123456';page.verifyPassword();await fixture.whenStable();
    expect(api.reauthenticate).toHaveBeenCalledWith('throwaway','123456');expect(page.password).toBe('');expect(page.code).toBe('');expect(page.busy).toBeFalse();
  });
  it('supports existing-passkey reauthentication',async()=> {
    const fixture=await mount();fixture.componentInstance.verifyPasskey();await fixture.whenStable();expect(api.reauthenticateWithPasskey).toHaveBeenCalled();
  });
  it('failed registration is visible and permits retry; double click does not duplicate',async()=> {
    const fixture=await mount(),page=fixture.componentInstance;api.register.and.rejectWith(new Error('cancelled'));page.name='Phone';page.add();page.add();await fixture.whenStable();
    expect(api.register).toHaveBeenCalledTimes(1);expect(page.busy).toBeFalse();expect(page.error).not.toBe('');
  });
  it('unsupported browser still permits listing and renaming',async()=> {
    api.supported.and.returnValue(false);const fixture=await mount();expect(fixture.nativeElement.textContent).not.toContain('Agregar passkey');
    expect(fixture.nativeElement.textContent).toContain('Guardar nombre');
  });
  it('network failures do not leave the card loading',async()=> {
    api.list.and.returnValue(throwError(()=>new Error('offline')));const fixture=await mount();expect(fixture.componentInstance.busy).toBeFalse();expect(fixture.nativeElement.textContent).toContain('Reintentar');
  });
  it('cancelled removal does not revoke credential',async()=> {
    const fixture=await mount();await fixture.componentInstance.revoke(passkey);expect(api.revoke).not.toHaveBeenCalled();
  });
});
