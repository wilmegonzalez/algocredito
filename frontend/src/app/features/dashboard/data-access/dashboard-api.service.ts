import { Injectable } from '@angular/core';
import { ApiClient } from '../../../core/http/api-client';
import type { DashboardData, HomeData } from '../models/dashboard.models';

@Injectable({ providedIn: 'root' })
export class DashboardApiService extends ApiClient {
  /** Resumen numérico general (cartera, cobros, vencimientos). */
  dashboard() {
    return this.http.get<DashboardData>(`${this.base}/dashboard`);
  }

  /** Inicio por función operativa: pendientes, estado y acciones de quien entra. */
  home() {
    return this.http.get<HomeData>(`${this.base}/dashboard/home`);
  }

  /** Contexto operativo de quien entra: sucursal, fecha, caja, cajero, función. */
}
