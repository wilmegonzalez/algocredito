import { HttpClient, HttpParams } from '@angular/common/http';
import { inject } from '@angular/core';
import { environment } from '../../../environments/environment';

export type AuditFilters = {
  page: number;
  limit: number;
  search?: string;
  action?: string;
  actorId?: string;
  entityType?: string;
  result?: 'SUCCESS' | 'DENIED' | '';
  from?: string;
  to?: string;
  /** Revisión: interna, seguridad, administración o plataforma. */
  section?: string;
  /** Familia de eventos de las tarjetas de resumen. */
  group?: string;
  branchId?: string;
};

export abstract class ApiClient {
  protected readonly http = inject(HttpClient);
  protected readonly base = environment.apiUrl;

  protected auditParams(filters: AuditFilters | Omit<AuditFilters, 'actorId'>): HttpParams {
    let params = new HttpParams().set('page', filters.page).set('limit', filters.limit);
    for (const [key, value] of Object.entries(filters)) {
      if (key !== 'page' && key !== 'limit' && value) params = params.set(key, String(value));
    }
    return params;
  }

  protected optionalParams(values: Record<string, string | number | boolean | null | undefined>): HttpParams {
    let params = new HttpParams();
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== null && value !== '') params = params.set(key, String(value));
    }
    return params;
  }
}
