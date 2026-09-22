import { Injectable } from '@angular/core';

/**
 * Claves de idempotencia estables entre reintentos.
 *
 * Un desembolso, un cierre o una reversión llevan una clave para que el
 * servidor no los haga dos veces. Esa promesa solo se cumple si el
 * **reintento usa la misma clave**: si la respuesta se pierde —la conexión
 * se cae justo después de enviar— y el segundo intento genera una clave
 * nueva, el servidor ve dos operaciones distintas y hace la segunda.
 *
 * Aquí la clave se crea una vez por «intento lógico» (`scope`) y se
 * conserva hasta que la operación se confirma. Fallar no la libera:
 * reintentar reutiliza la misma. Confirmar sí.
 */
/** Forma de un UUID, la que exige `crypto.randomUUID` en las firmas tipadas. */
export type IdempotencyKey = `${string}-${string}-${string}-${string}-${string}`;

@Injectable({ providedIn: 'root' })
export class IdempotencyKeysService {
  private readonly keys = new Map<string, IdempotencyKey>();

  /** La clave del intento en curso para ese ámbito, o una nueva si no hay. */
  keyFor(scope: string): IdempotencyKey {
    const existing = this.keys.get(scope);
    if (existing) return existing;
    const created = crypto.randomUUID();
    this.keys.set(scope, created);
    return created;
  }

  /** Tras confirmar: el siguiente intento es otra operación. */
  release(scope: string): void {
    this.keys.delete(scope);
  }

  /** Cuántos ámbitos siguen abiertos; útil en pruebas y diagnósticos. */
  get pending(): number {
    return this.keys.size;
  }
}
