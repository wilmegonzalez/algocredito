import { Component, inject } from '@angular/core';
import { LucideUndo2 as Undo2, LucideX as X } from '@lucide/angular';
import { IconComponent } from './icon.component';
import { UndoService } from '../services/undo.service';

/**
 * Aviso con la opción de deshacer, anclado abajo.
 *
 * Solo aparece para operaciones administrativas. Un pago o un desembolso
 * nunca llegan aquí: el propio servicio los rechaza.
 */
@Component({
  selector: 'app-undo-bar',
  standalone: true,
  imports: [IconComponent],
  template: `
    @if (undo.offer(); as offer) {
      <div class="undo-bar" role="status" aria-live="polite">
        <span class="undo-text">{{ offer.text }}</span>
        <button type="button" class="undo-action"
          [disabled]="offer.running" (click)="undo.run()">
          <lucide-icon [img]="icons.Undo2" [size]="15" />
          {{ offer.running ? 'Deshaciendo…' : 'Deshacer' }}
        </button>
        <button type="button" class="undo-close" aria-label="Cerrar aviso"
          (click)="undo.dismiss()">
          <lucide-icon [img]="icons.X" [size]="15" />
        </button>
      </div>
    }
  `,
  styles: [`
    .undo-bar {
      position: fixed;
      left: 50%;
      bottom: 1.25rem;
      transform: translateX(-50%);
      z-index: 60;
      display: flex;
      align-items: center;
      gap: 0.85rem;
      max-width: min(32rem, calc(100vw - 2rem));
      padding: 0.7rem 0.9rem;
      border-radius: 0.65rem;
      background: var(--bg-info-deep);
      color: var(--text-info-surface);
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.25);
      font-size: 0.85rem;
    }
    .undo-text { flex: 1; min-width: 0; }
    .undo-action {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.3rem 0.6rem;
      border: 1px solid rgba(249, 250, 251, 0.35);
      border-radius: 0.45rem;
      background: transparent;
      color: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .undo-action[disabled] { opacity: 0.6; cursor: progress; }
    .undo-close {
      border: 0;
      background: transparent;
      color: inherit;
      opacity: 0.7;
      cursor: pointer;
    }
  `]
})
export class UndoBarComponent {
  readonly undo = inject(UndoService);
  readonly icons = { Undo2, X };
}
