import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { RouterLink } from '@angular/router';

/**
 * Acción rápida de una ficha.
 *
 * `route` navega a la pantalla autoritativa correspondiente. Ninguna acción
 * calcula ni decide nada aquí: la lógica financiera vive en el backend y esto
 * solo lleva al sitio donde se ejecuta.
 */
export type QuickAction = {
  label: string;
  route: string;
  queryParams?: Record<string, string>;
  /** Permiso exigido. La ficha filtra antes de pasarlas. */
  permission: string;
  /** Destaca la acción principal de la ficha. */
  primary?: boolean;
  /** Motivo por el que no está disponible ahora mismo. */
  disabledReason?: string;
};

/**
 * Fila de acciones rápidas de una ficha.
 *
 * Una acción que no se puede hacer ahora se muestra deshabilitada **con su
 * motivo** en vez de desaparecer: que un botón se esfume sin explicación deja
 * al usuario buscando algo que no está.
 */
@Component({
  standalone: true,
  selector: 'app-quick-actions',
  imports: [CommonModule, RouterLink],
  template: `
    @if (actions.length) {
      <nav class="quick-actions" [attr.aria-label]="label">
        @for (action of actions; track action.label) {
          @if (action.disabledReason) {
            <button type="button" class="quick-action" disabled
              [title]="action.disabledReason">
              {{ action.label }}
            </button>
          } @else {
            <a class="quick-action" [class.primary]="action.primary"
              [routerLink]="action.route"
              [queryParams]="action.queryParams ?? {}">
              {{ action.label }}
            </a>
          }
        }
      </nav>
    }
  `,
  styles: [`
    .quick-actions {
      display: flex; flex-wrap: wrap; gap: 7px;
      padding: 12px 0; border-top: 1px dashed var(--border-accent-border);
    }
    .quick-action {
      display: inline-flex; align-items: center; padding: 7px 12px;
      border: 1px solid var(--border-accent-border); border-radius: 8px; background: var(--bg-neutral-surface);
      color: var(--text-accent-strong); font-weight:600; font-size:12px; font-family:inherit; text-decoration: none;
      cursor: pointer; transition: border-color .15s ease, background .15s ease;
    }
    .quick-action:hover:not([disabled]) { border-color: var(--border-accent-soft); background: var(--bg-accent-surface); }
    .quick-action.primary { border-color: var(--border-accent-strong); background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    .quick-action[disabled] { opacity: .5; cursor: not-allowed; }
    .quick-action:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: 2px; }
  `]
})
export class QuickActionsComponent {
  @Input({ required: true }) actions: QuickAction[] = [];
  @Input() label = 'Acciones rápidas';
}
