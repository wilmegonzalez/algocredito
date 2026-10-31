import { Injectable, inject } from '@angular/core';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { ApiService, ApiError } from './api.service';
import { SessionStore, type AdminProfile } from './session.store';
interface Options<T>{challengeId:string;options:T}
export interface AdminPasskey {id:string;name:string;createdAt:string;lastUsedAt:string|null}
@Injectable({providedIn:'root'})
export class PasskeysService {
 private readonly api=inject(ApiService);
 private readonly session=inject(SessionStore);
 readonly supported=window.isSecureContext && typeof PublicKeyCredential !== 'undefined' && !/^[\d.]+$|:/.test(location.hostname);
 list(){return this.api.get<{maximum:number;passkeys:AdminPasskey[]}>('/passkeys');}
 async login(){
  const ticket=await this.api.post<Options<PublicKeyCredentialRequestOptionsJSON>>('/auth/passkeys/options');
  const {startAuthentication}=await import('@simplewebauthn/browser');
  const response=await startAuthentication({optionsJSON:ticket.options});
  const result=await this.api.post<{csrfToken:string;admin:AdminProfile}>('/auth/passkeys/verify',{challengeId:ticket.challengeId,response});
  this.session.set(result.admin,result.csrfToken);
 }
 async register(name:string){
  const ticket=await this.api.post<Options<PublicKeyCredentialCreationOptionsJSON>>('/passkeys/register/options');
  const {startRegistration}=await import('@simplewebauthn/browser');
  const response=await startRegistration({optionsJSON:ticket.options});
  return this.api.post('/passkeys/register/verify',{challengeId:ticket.challengeId,response,name});
 }
 async reauth(){
  const ticket=await this.api.post<Options<PublicKeyCredentialRequestOptionsJSON>>('/passkeys/reauth/options');
  const {startAuthentication}=await import('@simplewebauthn/browser');
  const response=await startAuthentication({optionsJSON:ticket.options});
  return this.api.post('/passkeys/reauth/verify',{challengeId:ticket.challengeId,response});
 }
 rename(id:string,name:string){return this.api.post(`/passkeys/${id}/rename`,{name});}
 async revoke(id:string,reason:string){await this.api.post(`/passkeys/${id}/revoke`,{reason});this.session.clear();}
}
export function passkeyMessage(error:unknown):string {
 if(error instanceof ApiError)return error.message;
 const code=(error as {name?:string;code?:string});
 if(['NotAllowedError','AbortError'].includes(code?.name??'') || code?.code==='ERROR_CEREMONY_ABORTED')return 'La verificación no se completó. Puedes volver a intentarlo.';
 if(code?.name==='InvalidStateError' || code?.code==='ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')return 'Esta llave de acceso ya está registrada.';
 if(code?.name==='SecurityError')return 'No se puede usar una llave de acceso desde esta dirección. Revisa la conexión segura.';
 return 'No se pudo usar la llave de acceso. Prueba de nuevo o usa contraseña y código autenticador.';
}
