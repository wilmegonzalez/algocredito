import { Injectable, inject } from '@angular/core';
import { SessionService } from '../../core/session.service';
import {
  DRAFT_VERSION,
  draftKey,
  isUsableDraft,
  parseDraft,
  worthSaving,
  type StoredDraft
} from './draft-storage.logic';

/**
 * Guarda y recupera borradores de formularios largos.
 *
 * Solo toca `localStorage`: los borradores no salen del navegador hasta que
 * la persona confirma. Las reglas —clave, caducidad, si merece guardarse—
 * viven en `draft-storage.logic.ts` y se prueban sin navegador.
 *
 * El almacenamiento puede fallar (modo privado, cuota llena, política del
 * navegador). Ninguna de esas situaciones puede impedir capturar un
 * cliente, así que todo va envuelto: si guardar falla, se sigue trabajando
 * sin red de seguridad, pero se sigue.
 */
@Injectable({ providedIn: 'root' })
export class DraftStorageService {
  private readonly session = inject(SessionService);

  private keyFor(kind: string): string | null {
    const current = this.session.session();
    // Sin sesión no hay a quién pertenecer el borrador: no se guarda.
    if (!current?.organization?.id || !current?.user?.id) return null;
    return draftKey({
      kind,
      tenantId: current.organization.id,
      userId: current.user.id
    });
  }

  /**
   * Guarda el borrador si tiene contenido que valga la pena.
   *
   * @returns `false` si no se guardó, por no tener sesión, no haber
   * contenido suficiente o fallar el almacenamiento.
   */
  save<T extends Record<string, unknown>>(
    kind: string,
    draftId: string,
    value: T,
    options: { ignoreFields?: readonly string[] } = {}
  ): boolean {
    const key = this.keyFor(kind);
    if (!key || !draftId) return false;
    if (!worthSaving(value, 2, options.ignoreFields ?? [])) {
      // Un formulario casi vacío no es trabajo que perder; además, si antes
      // hubo un borrador y ahora se vació, se retira.
      this.discard(kind);
      return false;
    }
    const draft: StoredDraft<T> = {
      version: DRAFT_VERSION,
      draftId,
      savedAt: Date.now(),
      value
    };
    try {
      localStorage.setItem(key, JSON.stringify(draft));
      return true;
    } catch {
      return false;
    }
  }

  /** Devuelve el borrador guardado, o `null` si no hay uno utilizable. */
  restore<T>(kind: string): StoredDraft<T> | null {
    const key = this.keyFor(kind);
    if (!key) return null;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return null;
    }
    const draft = parseDraft<T>(raw);
    if (!isUsableDraft(draft)) {
      // Caducado o de otra versión: se retira para no volver a ofrecerlo.
      this.discard(kind);
      return null;
    }
    return draft;
  }

  /**
   * Retira el borrador.
   *
   * Se llama **siempre** tras confirmar con éxito. Un borrador que
   * sobreviva a su propio envío es exactamente lo que crea duplicados
   * cuando alguien lo recupera después.
   */
  discard(kind: string): void {
    const key = this.keyFor(kind);
    if (!key) return;
    try {
      localStorage.removeItem(key);
    } catch {
      // Nada que hacer: el borrador caducará solo.
    }
  }
}
