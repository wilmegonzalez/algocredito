import { Injectable } from '@angular/core';

/** Mantiene una sola lista de acciones de fila abierta en toda la aplicación. */
@Injectable({ providedIn: 'root' })
export class RowActionsMenuCoordinatorService {
  private activeId = '';
  private closeActive: (() => void) | null = null;

  open(id: string, close: () => void): void {
    if (this.activeId && this.activeId !== id) this.closeActive?.();
    this.activeId = id;
    this.closeActive = close;
  }

  close(id: string): void {
    if (this.activeId !== id) return;
    this.activeId = '';
    this.closeActive = null;
  }
}
