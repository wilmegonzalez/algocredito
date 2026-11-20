import { Injectable, inject } from '@angular/core';
import { SensitiveBrowserStateService } from '../../core/sensitive-browser-state.service';

const PREFIX = 'list-state.';

/**
 * Recuerda los filtros, la búsqueda y la página de un listado mientras dura la
 * sesión en esta pestaña.
 *
 * Al abrir una ficha y volver, el listado aparece como se dejó. Una búsqueda
 * puede contener el nombre o la identificación de un cliente: por eso vive
 * solo en la memoria del documento, ligada a usuario, empresa y sesión, y se
 * borra al cerrar sesión o cambiar de empresa (R-03). Nunca va a la URL ni al
 * almacenamiento del navegador.
 */
@Injectable({ providedIn: 'root' })
export class ListStateService {
  private readonly sensitive = inject(SensitiveBrowserStateService);

  /** Estado guardado del listado, o `null` si no hay o no hay sesión. */
  restore<T extends object>(list: string): Partial<T> | null {
    const value = this.sensitive.read<Partial<T>>(PREFIX + list);
    return value && typeof value === 'object' ? value : null;
  }

  /** Guarda el estado; sin sesión vigente no escribe nada. */
  remember<T extends object>(list: string, state: T): void {
    this.sensitive.write(PREFIX + list, state, this.sensitive.capture(), false);
  }

  forget(list: string): void {
    this.sensitive.remove(PREFIX + list, this.sensitive.capture());
  }
}

/** Copia solo los campos esperados y con su mismo tipo: un valor ajeno no llega al listado. */
export function pickListState<T extends object>(defaults: T, saved: Partial<T> | null): T {
  const result = { ...defaults };
  if (!saved) return result;
  for (const key of Object.keys(defaults) as (keyof T)[]) {
    const value = saved[key];
    if (value !== undefined && typeof value === typeof defaults[key]) result[key] = value as T[keyof T];
  }
  return result;
}
