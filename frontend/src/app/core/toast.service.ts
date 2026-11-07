import { SensitiveBrowserStateService } from './sensitive-browser-state.service';
import { DestroyRef, Injectable, inject, signal } from '@angular/core';

export type ToastKind = 'success' | 'error' | 'info';

export interface ToastMessage {
  id: number;
  kind: ToastKind;
  text: string;
}

@Injectable({ providedIn: 'root' })
export class ToastService {
  private nextId = 1;
  private readonly state = signal<ToastMessage[]>([]);
  readonly messages = this.state.asReadonly();

  constructor() {
    const unregister = inject(SensitiveBrowserStateService).onClear(() => this.state.set([]));
    inject(DestroyRef).onDestroy(unregister);
  }

  success(text: string): void { this.show('success', text); }
  error(text: string): void { this.show('error', text); }
  info(text: string): void { this.show('info', text); }

  dismiss(id: number): void {
    this.state.update((messages) => messages.filter((message) => message.id !== id));
  }

  private show(kind: ToastKind, text: string): void {
    const id = this.nextId++;
    this.state.update((messages) => [...messages, { id, kind, text }]);
    setTimeout(() => this.dismiss(id), 4500);
  }
}

