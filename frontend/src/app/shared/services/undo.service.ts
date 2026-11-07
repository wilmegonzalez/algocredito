import { SensitiveBrowserStateService, type SensitiveLease } from '../../core/sensitive-browser-state.service';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom, type Observable } from 'rxjs';
import { ToastService } from '../../core/toast.service';
import {
  UNDO_WINDOW_SECONDS,
  isUndoable,
  undoNotice,
  type UndoableOperation
} from './undo.logic';

export interface UndoOffer {
  id: number;
  operation: UndoableOperation;
  text: string;
  running: boolean;
}

/**
 * Aviso pasajero con la opción de deshacer.
 *
 * La operación original ya se ejecutó. Deshacer lanza la operación
 * contraria contra la misma API: el servidor vuelve a comprobar permisos,
 * estado y aislamiento, y ambas quedan en la auditoría.
 *
 * Solo admite las operaciones de la lista cerrada de `undo.logic.ts`.
 * Pedirle cualquier otra es un error de programación y se rechaza en
 * caliente en lugar de degradar en silencio.
 */
@Injectable({ providedIn: 'root' })
export class UndoService {
  private readonly privacy = inject(SensitiveBrowserStateService);
  private readonly toasts = inject(ToastService);
  constructor() { this.privacy.onClear(() => this.dismiss()); }
  private nextId = 1;
  private readonly state = signal<UndoOffer | null>(null);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private reverse: (() => Observable<unknown>) | null = null;
  /** Aviso a la pantalla para que recargue tras deshacer. */
  private undone: (() => void) | null = null;

  readonly offer = this.state.asReadonly();
  readonly windowSeconds = UNDO_WINDOW_SECONDS;

  /**
   * Ofrece deshacer una operación ya ejecutada.
   *
   * @param reverse Llamada que ejecuta la operación contraria. Debe ser una
   *   petición real a la API, nunca un cambio solo visual.
   */
  present(input: {
    operation: UndoableOperation;
    subject: string;
    reverse: () => Observable<unknown>;
    onUndone?: () => void;
  }, lease: SensitiveLease | null = this.privacy.capture()): void {
    if (!this.privacy.matches(lease)) return;
    if (!isUndoable(input.operation)) {
      throw new Error(
        `La operación ${input.operation} no admite deshacer desde un aviso.`
      );
    }
    this.clearTimer();
    this.reverse = input.reverse;
    this.undone = input.onUndone ?? null;
    this.state.set({
      id: this.nextId++,
      operation: input.operation,
      text: undoNotice({ operation: input.operation, subject: input.subject }),
      running: false
    });
    this.timer = setTimeout(
      () => this.dismiss(),
      UNDO_WINDOW_SECONDS * 1000
    );
  }

  dismiss(): void {
    this.clearTimer();
    this.reverse = null;
    this.undone = null;
    this.state.set(null);
  }

  /**
   * Ejecuta la operación contraria.
   *
   * Si el servidor la rechaza —porque cambió el estado, porque faltan
   * permisos— se dice el motivo y el aviso se retira: fingir que se
   * deshizo sería mentir sobre el estado real.
   */
  async run(): Promise<void> {
    const current = this.state();
    const reverse = this.reverse;
    if (!current || current.running || !reverse) return;
    this.clearTimer();
    this.state.set({ ...current, running: true });
    try {
      await firstValueFrom(reverse());
      this.toasts.success('Operación deshecha.');
      this.undone?.();
    } catch {
      this.toasts.error(
        'No pudimos deshacer la operación. Revisa el estado actual del registro.'
      );
    } finally {
      this.reverse = null;
      this.undone = null;
      this.state.set(null);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
