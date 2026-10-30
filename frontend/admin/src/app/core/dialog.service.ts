import { Injectable, signal } from '@angular/core';

export interface ReasonRequest { title: string; message?: string; confirmLabel: string; danger?: boolean; minLength?: number; resolve: (value: string | null) => void }
export interface ReauthRequest { resolve: (ok: boolean) => void }

/** Confirmaciones con motivo y reautenticación; los muestra el componente raíz. */
@Injectable({ providedIn: 'root' })
export class DialogService {
  readonly reasonRequest = signal<ReasonRequest | null>(null);
  readonly reauthRequest = signal<ReauthRequest | null>(null);
  readonly toast = signal<{ kind: 'success' | 'error'; text: string } | null>(null);
  private toastTimer: ReturnType<typeof setTimeout> | undefined;

  askReason(options: Omit<ReasonRequest, 'resolve'>): Promise<string | null> {
    return new Promise((resolve) => this.reasonRequest.set({ ...options, resolve: (value) => { this.reasonRequest.set(null); resolve(value); } }));
  }

  reauthenticate(): Promise<boolean> {
    return new Promise((resolve) => this.reauthRequest.set({ resolve: (ok) => { this.reauthRequest.set(null); resolve(ok); } }));
  }

  notify(kind: 'success' | 'error', text: string): void {
    this.toast.set({ kind, text });
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast.set(null), 6000);
  }
}
