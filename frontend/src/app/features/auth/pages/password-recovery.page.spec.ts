import {TestBed} from '@angular/core/testing';
import {Component,signal} from '@angular/core';
import {Location} from '@angular/common';
import {provideLocationMocks} from '@angular/common/testing';
import {HttpErrorResponse} from '@angular/common/http';
import {provideRouter} from '@angular/router';
import {RouterTestingHarness} from '@angular/router/testing';
import {of,throwError} from 'rxjs';
import {PasswordRecoveryPage} from './password-recovery.page';
import {AuthApiService} from '../data-access/auth-api.service';
import {BrandService} from '../../../core/brand.service';

@Component({standalone:true,template:''}) class LoginStub {}
const TOKEN='A'.repeat(43);
const policy={minimumLength:14,requireLowercase:true,requireUppercase:true,requireNumber:true,requireSpecial:false};
const tokenError=(code:string)=>throwError(()=>new HttpErrorResponse({status:400,error:{code,message:'x'}}));

describe('Recuperación de contraseña',()=>{
 async function render(enabled:boolean|null,url='/recuperar-contrasena'){
  const api=jasmine.createSpyObj('AuthApiService',['deploymentConfig','requestPasswordRecovery','verifyPasswordRecovery','completePasswordRecovery']);
  api.deploymentConfig.and.returnValue(enabled===null?throwError(()=>new Error('offline')):of({passwordRecoveryEnabled:enabled}));
  api.verifyPasswordRecovery.and.returnValue(of({expiresAt:new Date(Date.now()+1800000).toISOString(),passwordPolicy:policy}));
  api.requestPasswordRecovery.and.returnValue(of({message:'ok'}));
  api.completePasswordRecovery.and.returnValue(of(undefined));
  TestBed.configureTestingModule({providers:[
   provideRouter([{path:'recuperar-contrasena',component:PasswordRecoveryPage},{path:'acceso',component:LoginStub}]),provideLocationMocks(),
   {provide:AuthApiService,useValue:api},{provide:BrandService,useValue:{appName:signal('AlgoCrédito')}}]});
  const harness=await RouterTestingHarness.create();
  const instance=await harness.navigateByUrl(url,PasswordRecoveryPage);
  await harness.fixture.whenStable();harness.detectChanges();
  const page=instance as unknown as Record<string,any>;
  const element=()=>harness.routeNativeElement as HTMLElement;
  const text=()=>{harness.detectChanges();return element().textContent ?? '';};
  const settle=async()=>{await harness.fixture.whenStable();harness.detectChanges();};
  return{harness,api,page,text,element,settle,location:TestBed.inject(Location)};
 }

 describe('disponibilidad decidida por backend',()=>{
  it('sin entrega no muestra formularios ni permite solicitudes desde el componente',async()=>{
   const{element,api,page}=await render(false);expect(element().querySelector('form')).toBeNull();expect(element().textContent).toContain('no está disponible');
   await page['request'](new Event('submit'));await page['complete'](new Event('submit'));
   expect(api.requestPasswordRecovery).not.toHaveBeenCalled();expect(api.completePasswordRecovery).not.toHaveBeenCalled();
  });
  it('si no puede consultar disponibilidad permanece cerrado',async()=>{
   const{element}=await render(null);expect(element().querySelector('form')).toBeNull();
  });
  it('solo muestra el envío cuando el servidor confirma su disponibilidad',async()=>{
   const{element}=await render(true);expect(element().querySelector('form input[type=email]')).not.toBeNull();
  });
 });

 it('solicitar un enlace muestra siempre la misma confirmación genérica',async()=>{
  const{page,api,text}=await render(true);page['email']='  persona@example.test ';
  await page['request'](new Event('submit'));
  expect(api.requestPasswordRecovery).toHaveBeenCalledOnceWith('persona@example.test');
  expect(text()).toContain('Si el correo corresponde a una cuenta activa');
 });

 it('un fallo del servicio al solicitar se informa y permite reintentar',async()=>{
  const{page,api,text}=await render(true);page['email']='persona@example.test';
  api.requestPasswordRecovery.and.returnValue(throwError(()=>new HttpErrorResponse({status:503,error:{code:'PASSWORD_RECOVERY_UNAVAILABLE',message:'La recuperación por correo no está disponible.'}})));
  await page['request'](new Event('submit'));
  expect(text()).toContain('no está disponible');expect(page['view']()).toBe('request');
 });

 it('el token se retira de la URL y se comprueba antes de pedir la contraseña',async()=>{
  const{page,api,text,element,location}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
  expect(location.path(true)).toBe('/recuperar-contrasena');
  expect(api.verifyPasswordRecovery).toHaveBeenCalledOnceWith(TOKEN);
  expect(page['view']()).toBe('reset');
  expect(text()).toContain('Mínimo 14 caracteres');
  expect(element().querySelectorAll('input[autocomplete=new-password]').length).toBe(2);
 });

 it('un enlace abierto en la misma pestaña (solo cambia el fragmento) se comprueba',async()=>{
  const{harness,page,api,settle,location}=await render(true);
  page['email']='persona@example.test';await page['request'](new Event('submit'));expect(page['view']()).toBe('sent');
  const same=await harness.navigateByUrl(`/recuperar-contrasena#token=${TOKEN}`);await settle();
  expect(same as unknown).toBe(page);
  expect(api.verifyPasswordRecovery).toHaveBeenCalledOnceWith(TOKEN);expect(page['view']()).toBe('reset');
  expect(location.path(true)).toBe('/recuperar-contrasena');
 });

 for(const [code,view,copy] of [['RECOVERY_TOKEN_EXPIRED','expired','venció'],['RECOVERY_TOKEN_USED','used','ya se usó'],['RECOVERY_TOKEN_INVALID','invalid','no es válido']] as const){
  it(`un enlace ${view} se explica y ofrece pedir uno nuevo`,async()=>{
   const{page,api,text,element,settle}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
   api.verifyPasswordRecovery.and.returnValue(tokenError(code));
   await page['verify']();await settle();
   expect(page['view']()).toBe(view);expect(text()).toContain(copy);
   expect(element().querySelector('form')).toBeNull();
   page['requestNewLink']();expect(page['view']()).toBe('request');
  });
 }

 it('un token con formato inválido se rechaza sin llamar al servidor',async()=>{
  const{page,api}=await render(true,'/recuperar-contrasena#token=corto');
  expect(page['view']()).toBe('invalid');expect(api.verifyPasswordRecovery).not.toHaveBeenCalled();
 });

 it('un fallo de red al comprobar no se presenta como enlace vencido',async()=>{
  const{page,api,settle}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
  api.verifyPasswordRecovery.and.returnValue(throwError(()=>new HttpErrorResponse({status:0})));
  await page['verify']();await settle();expect(page['view']()).toBe('verify-error');
 });

 it('solo envía la contraseña cuando cumple la política y coincide; al terminar la borra',async()=>{
  const{page,api,text}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
  page['password']='Corta1';page['confirm']='Corta1';await page['complete'](new Event('submit'));
  expect(api.completePasswordRecovery).not.toHaveBeenCalled();
  page['password']='Contrasena-Nueva-2026';page['confirm']='Contrasena-Nueva-2027';await page['complete'](new Event('submit'));
  expect(api.completePasswordRecovery).not.toHaveBeenCalled();
  page['confirm']='Contrasena-Nueva-2026';await page['complete'](new Event('submit'));
  expect(api.completePasswordRecovery).toHaveBeenCalledOnceWith(TOKEN,'Contrasena-Nueva-2026');
  expect(page['view']()).toBe('done');expect(page['password']).toBe('');expect(text()).toContain('verificación en dos pasos');
 });

 it('si el enlace vence mientras se escribe, se muestra el estado vencido',async()=>{
  const{page,api}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
  api.completePasswordRecovery.and.returnValue(tokenError('RECOVERY_TOKEN_EXPIRED'));
  page['password']='Contrasena-Nueva-2026';page['confirm']='Contrasena-Nueva-2026';await page['complete'](new Event('submit'));
  expect(page['view']()).toBe('expired');expect(page['password']).toBe('');
 });

 it('una contraseña rechazada por el servidor muestra su motivo y conserva el formulario',async()=>{
  const{page,api,text}=await render(true,`/recuperar-contrasena#token=${TOKEN}`);
  api.completePasswordRecovery.and.returnValue(throwError(()=>new HttpErrorResponse({status:422,error:{code:'PASSWORD_POLICY',message:'La contraseña debe contener un carácter especial.'}})));
  page['password']='Contrasena-Nueva-2026';page['confirm']='Contrasena-Nueva-2026';await page['complete'](new Event('submit'));
  expect(page['view']()).toBe('reset');expect(text()).toContain('carácter especial');
 });
});
