import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { startAuthentication, startRegistration, browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { ApiClient } from '../../../core/http/api-client';
import type { AuthResponse } from '../models/auth.models';

export interface PasskeySummary {
  id: string; name: string; createdAt: string; lastUsedAt: string | null;
  backupEligible: boolean; backupState: boolean;
}
export interface PasskeyList { maximum: number; passkeys: PasskeySummary[]; }
interface Ceremony<T> { challengeId: string; options: T; }
@Injectable({ providedIn: 'root' })
export class PasskeysApiService extends ApiClient {
  supported(): boolean { return browserSupportsWebAuthn() && window.isSecureContext; }
  list() { return this.http.get<PasskeyList>(`${this.base}/auth/passkeys`); }
  async login(): Promise<AuthResponse> {
    const ceremony = await firstValueFrom(this.http.post<Ceremony<PublicKeyCredentialRequestOptionsJSON>>(
      `${this.base}/auth/passkeys/login/options`, {}));
    const response = await startAuthentication({ optionsJSON: ceremony.options });
    return firstValueFrom(this.http.post<AuthResponse>(`${this.base}/auth/passkeys/login/verify`, {
      challengeId: ceremony.challengeId, response
    }));
  }
  async reauthenticateWithPasskey(): Promise<void> {
    const ceremony = await firstValueFrom(this.http.post<Ceremony<PublicKeyCredentialRequestOptionsJSON>>(
      `${this.base}/auth/passkeys/step-up/options`, {}));
    const response = await startAuthentication({ optionsJSON: ceremony.options });
    await firstValueFrom(this.http.post(`${this.base}/auth/passkeys/step-up/verify`, { challengeId: ceremony.challengeId, response }));
  }
  reauthenticate(password: string, code: string) {
    return this.http.post(`${this.base}/auth/passkeys/reauthenticate`, { password, code });
  }
  async register(name: string): Promise<void> {
    const ceremony = await firstValueFrom(this.http.post<Ceremony<PublicKeyCredentialCreationOptionsJSON>>(
      `${this.base}/auth/passkeys/registration/options`, {}));
    const response = await startRegistration({ optionsJSON: ceremony.options });
    await firstValueFrom(this.http.post(`${this.base}/auth/passkeys/registration/verify`, {
      challengeId: ceremony.challengeId, response, name
    }));
  }
  rename(id: string, name: string) { return this.http.patch(`${this.base}/auth/passkeys/${id}`, { name }); }
  revoke(id: string) { return this.http.delete(`${this.base}/auth/passkeys/${id}`); }
}
