import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';
import { SessionStore, type AdminProfile } from './session.store';

interface SessionResponse { csrfToken: string; admin: AdminProfile }

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly api = inject(ApiService);
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionStore);
  private restoring: Promise<boolean> | null = null;

  /** Recupera la sesión tras recargar: el servidor emite un CSRF nuevo para esta sesión. */
  restore(): Promise<boolean> {
    if (this.session.authenticated()) return Promise.resolve(true);
    this.restoring ??= firstValueFrom(this.http.get<SessionResponse>('/admin-api/auth/session'))
      .then((response) => { this.session.set(response.admin, response.csrfToken); return true; })
      .catch(() => false)
      .finally(() => { this.restoring = null; });
    return this.restoring;
  }

  login(email: string, password: string) { return this.api.post<{ stage: string }>('/auth/login', { email, password }); }

  async verifyMfa(code: string): Promise<void> {
    const response = await this.api.post<SessionResponse>('/auth/mfa', { code });
    this.session.set(response.admin, response.csrfToken);
  }

  reauth(password: string, code: string) { return this.api.post('/auth/reauth', { password, code }); }

  async logout(): Promise<void> {
    try { await this.api.post('/auth/logout'); } finally { this.session.clear(); }
  }
}
