import {TestBed} from '@angular/core/testing';
import {signal} from '@angular/core';
import {provideRouter} from '@angular/router';
import {of,throwError} from 'rxjs';
import {PasswordRecoveryPage} from './password-recovery.page';
import {AuthApiService} from '../data-access/auth-api.service';
import {BrandService} from '../../../core/brand.service';

describe('Recuperación: disponibilidad decidida por backend',()=>{
 function render(enabled:boolean|null){
  const api=jasmine.createSpyObj('AuthApiService',['deploymentConfig','requestPasswordRecovery','completePasswordRecovery']);
  api.deploymentConfig.and.returnValue(enabled===null?throwError(()=>new Error('offline')):of({passwordRecoveryEnabled:enabled}));
  TestBed.configureTestingModule({imports:[PasswordRecoveryPage],providers:[provideRouter([]),{provide:AuthApiService,useValue:api},{provide:BrandService,useValue:{appName:signal('AlgoCrédito')}}]});
  const fixture=TestBed.createComponent(PasswordRecoveryPage);fixture.detectChanges();return{fixture,api};
 }
 it('sin entrega no muestra formularios ni permite solicitudes desde el componente',async()=>{
  const{fixture,api}=render(false);expect(fixture.nativeElement.querySelector('form')).toBeNull();expect(fixture.nativeElement.textContent).toContain('no está disponible');
  await fixture.componentInstance.request(new Event('submit'));await fixture.componentInstance.complete(new Event('submit'));
  expect(api.requestPasswordRecovery).not.toHaveBeenCalled();expect(api.completePasswordRecovery).not.toHaveBeenCalled();
 });
 it('si no puede consultar disponibilidad permanece cerrado',()=>{
  const{fixture}=render(null);expect(fixture.nativeElement.querySelector('form')).toBeNull();
 });
 it('solo muestra el envío cuando el servidor confirma su disponibilidad',()=>{
  const{fixture}=render(true);expect(fixture.nativeElement.querySelector('form')).not.toBeNull();
 });
});
