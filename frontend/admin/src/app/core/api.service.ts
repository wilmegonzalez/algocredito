import { HttpClient, HttpErrorResponse, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { DialogService } from './dialog.service';
import { SessionStore } from './session.store';

export interface ApiErrorBody { code?: string; message?: string; requestId?: string; issues?: Array<{ path: string; message: string }> }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly requestId?: string) { super(message); }
}

/**
 * Cliente del API del panel (mismo origen, /admin-api). La cookie de sesión
 * es HttpOnly; el token CSRF vive solo en memoria y acompaña a cada mutación.
 * 428 abre la reautenticación y repite la operación una vez; 401 lleva al login.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  private readonly http = inject(HttpClient);
  private readonly session = inject(SessionStore);
  private readonly router = inject(Router);
  private readonly dialogs = inject(DialogService);

  get<T>(path: string, params: Record<string, string | number | boolean | undefined | null> = {}): Promise<T> {
    let query = new HttpParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== '') query = query.set(key, String(value));
    }
    return this.run(() => firstValueFrom(this.http.get<T>(`/admin-api${path}`, { params: query })));
  }

  post<T>(path: string, body: unknown = {}): Promise<T> {
    return this.run(() => firstValueFrom(this.http.post<T>(`/admin-api${path}`, body, {
      headers: this.session.csrf() ? { 'X-CSRF-Token': this.session.csrf()! } : {}
    })), true);
  }

  postDownload(path: string, body: unknown): Promise<Blob> {
    return this.run(() => firstValueFrom(this.http.post(`/admin-api${path}`, body, {responseType:'blob',headers:this.session.csrf()?{'X-CSRF-Token':this.session.csrf()!}:{}})),true);
  }

  async download(path: string): Promise<Blob> {
    return this.run(() => firstValueFrom(this.http.get(`/admin-api${path}`, { responseType: 'blob' })));
  }

  private async run<T>(call: () => Promise<T>, retryOnReauth = false): Promise<T> {
    try {
      return await call();
    } catch (error) {
      const failure = this.toError(error);
      if (failure.status === 428 && retryOnReauth && await this.dialogs.reauthenticate()) return this.run(call, false);
      if (failure.status === 401 && !['ADMIN_REAUTH_FAILED', 'ADMIN_MFA_INVALID', 'ADMIN_LOGIN_FAILED', 'ADMIN_PASSKEY_INVALID'].includes(failure.code)) {
        this.session.clear();
        void this.router.navigate(['/login'], { queryParams: { expired: failure.code === 'ADMIN_SESSION_EXPIRED' ? 1 : null } });
      }
      throw failure;
    }
  }

  private toError(error: unknown): ApiError {
    if (error instanceof ApiError) return error;
    if (error instanceof HttpErrorResponse) {
      const body = (typeof error.error === 'object' && error.error ? error.error : {}) as ApiErrorBody;
      const detail = body.issues?.length ? ` (${body.issues.map((issue) => issue.message).join('; ')})` : '';
      const message = error.status === 0 ? 'No se pudo contactar con el API del panel.' : `${body.message ?? 'Error inesperado.'}${detail}`;
      return new ApiError(error.status, body.code ?? `HTTP_${error.status}`, message, body.requestId);
    }
    return new ApiError(0, 'UNKNOWN', 'Error inesperado.');
  }
}
