import { Injectable, inject, signal } from '@angular/core';
import type { CanDeactivateFn } from '@angular/router';
import { ConfirmationService } from '../../core/confirmation.service';

/**
 * Cambios sin guardar, en un solo sitio.
 *
 * Cada formulario largo se registra (directiva `appUnsavedChanges`) y dice
 * si está sucio. Con eso el guardián de rutas, el cierre de un diálogo y el
 * aviso del navegador al recargar preguntan lo mismo, solo cuando hay algo
 * que perder: sin cambios no hay confirmación.
 */
@Injectable({ providedIn: 'root' })
export class UnsavedChangesService {
  private readonly confirmation = inject(ConfirmationService);
  private readonly forms = new Map<symbol, { isDirty: () => boolean; markSaved: () => void }>();
  private readonly dirtyState = signal(false);
  private listening = false;

  readonly dirty = this.dirtyState.asReadonly();

  register(token: symbol, isDirty: () => boolean, markSaved: () => void = () => undefined): void {
    this.forms.set(token, { isDirty, markSaved });
    this.ensureBeforeUnload();
    this.refresh();
  }

  unregister(token: symbol): void {
    this.forms.delete(token);
    this.refresh();
  }

  /** Recalcula; lo llama la directiva en cada cambio del formulario. */
  refresh(): void {
    let dirty = false;
    for (const form of this.forms.values()) {
      if (form.isDirty()) { dirty = true; break; }
    }
    this.dirtyState.set(dirty);
  }

  /** Tras guardar con éxito una pantalla entera: ya no hay nada que perder. */
  markAllSaved(): void {
    for (const form of this.forms.values()) form.markSaved();
    this.refresh();
  }

  hasUnsavedChanges(): boolean {
    this.refresh();
    return this.dirtyState();
  }

  /**
   * Pregunta solo si hay cambios. Devuelve true si se puede salir.
   */
  async confirmDiscard(what = 'los cambios'): Promise<boolean> {
    if (!this.hasUnsavedChanges()) return true;
    return this.confirmation.ask({
      title: 'Tienes cambios sin guardar.',
      message: `Si sales ahora, ${what} se perderán.`,
      confirmLabel: 'Salir sin guardar',
      cancelLabel: 'Continuar editando',
      tone: 'danger'
    });
  }

  /** El navegador avisa al recargar o cerrar la pestaña solo con cambios. */
  private ensureBeforeUnload(): void {
    if (this.listening || typeof window === 'undefined') return;
    this.listening = true;
    window.addEventListener('beforeunload', (event) => {
      if (!this.hasUnsavedChanges()) return;
      event.preventDefault();
      // Los navegadores modernos ignoran el texto, pero exigen returnValue.
      event.returnValue = '';
    });
  }
}

/** Guardián de rutas: pregunta antes de abandonar una pantalla con cambios. */
export const unsavedChangesGuard: CanDeactivateFn<unknown> = () =>
  inject(UnsavedChangesService).confirmDiscard();
