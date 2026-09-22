import { Injectable, computed, inject, signal } from '@angular/core';
import { catchError, of } from 'rxjs';
import { ApiClient } from './http/api-client';
import type { HomeFunctionCode, OperationalContext } from '../shared/models/operational-context.models';

/** Lectura del contexto operativo. Es de `core`: no depende de ninguna feature. */
@Injectable({ providedIn: 'root' })
export class OperationalContextApi extends ApiClient {
  operationalContext() {
    return this.http.get<OperationalContext>(`${this.base}/dashboard/context`);
  }
}

export const FUNCTION_LABELS: Readonly<Record<HomeFunctionCode, string>> = {
  GENERAL: 'General',
  CASHIER: 'Cajero',
  CASH_OFFICER: 'Oficial de caja',
  BUSINESS_OFFICER: 'Oficial de negocios'
};

/**
 * Contexto operativo de la sesión: empresa, sucursal, fecha operativa,
 * caja, código de cajero y función.
 *
 * Lo pide el armazón al entrar y cada vez que cambia la sucursal elegida;
 * el menú y la barra superior se organizan a partir de él. Sin respuesta
 * —o mientras llega— la función es General: el menú completo por permisos,
 * que es el estado seguro.
 */
@Injectable({ providedIn: 'root' })
export class OperationalContextService {
  private readonly api = inject(OperationalContextApi);
  private readonly state = signal<OperationalContext | null>(null);
  private readonly loadingState = signal(false);

  readonly context = this.state.asReadonly();
  readonly loading = this.loadingState.asReadonly();
  readonly functionCode = computed<HomeFunctionCode>(() => this.state()?.functionCode ?? 'GENERAL');
  readonly functionLabel = computed(() => FUNCTION_LABELS[this.functionCode()]);
  /**
   * La fecha operativa de la empresa, la que fija el servidor. Mientras no
   * llega, la fecha civil local del navegador; nunca el día UTC:
   * `toISOString().slice(0, 10)` a las 8 de la noche en Santo Domingo ya es
   * mañana, y una función operativa «desde hoy» quedaba para el día
   * siguiente.
   */
  readonly operationalDate = computed(() => this.state()?.operationalDate ?? localCalendarDate());

  load(): void {
    this.loadingState.set(true);
    this.api.operationalContext().pipe(catchError(() => of(null))).subscribe((context) => {
      this.state.set(context);
      this.loadingState.set(false);
    });
  }

  clear(): void {
    this.state.set(null);
  }
}

/** `AAAA-MM-DD` del reloj local, sin pasar por UTC. */
export function localCalendarDate(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
