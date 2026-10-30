import { Component, Input, booleanAttribute } from '@angular/core';
import type { LucideIconInput } from '@lucide/angular';
import { IconComponent } from './icon.component';

/**
 * Pantalla sin datos.
 *
 * Un estado vacío tiene que decir tres cosas: qué falta, por qué, y qué
 * hacer a continuación. Los que solo ponían un título en negrita dejaban a
 * la persona sin salida.
 *
 * Reutiliza `.empty-state` y `.empty-icon` de la hoja global en lugar de
 * traer sus propias medidas: si redefiniera tamaños, la pantalla que use el
 * componente se vería distinta de las que aún no lo usan, que es justo la
 * inconsistencia que viene a quitar. Solo añade lo que no existía —el matiz
 * del icono y la nota secundaria—.
 */
@Component({
  selector: 'app-empty-state',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div class="empty-state" [class.compact]="compact" [attr.data-tone]="tone">
      @if (icon) {
        <span class="empty-icon"><lucide-icon [img]="icon" [size]="22" /></span>
      }
      <h3>{{ title }}</h3>
      @if (message) { <p>{{ message }}</p> }
      <div class="empty-actions"><ng-content /></div>
      @if (note) { <small class="empty-note">{{ note }}</small> }
    </div>
  `,
  styles: [`
    /* El matiz distingue el vacío que está bien —no hay mora, nada
       pendiente— del que pide una acción. */
    [data-tone="POSITIVE"] .empty-icon { background: var(--bg-accent-subtle); color: var(--text-accent-strong); }
    [data-tone="NEUTRAL"] .empty-icon { background: var(--bg-neutral-subtle); color: var(--text-neutral-strong); }
    [data-tone="ATTENTION"] .empty-icon { background: var(--bg-warning-subtle); color: var(--text-warning-muted); }
    .empty-actions:empty { display: none; }
    :host { display: block; min-width: 0; }
    .empty-actions { display: flex; justify-content: center; align-items: center; gap: .75rem; flex-wrap: wrap; max-width: 100%; }
    .empty-note {
      margin-top: .55rem;
      max-width: 44ch;
      font-size: 11px;
      line-height: 1.5;
      color: var(--text-neutral-muted);
    }
  `]
})
export class EmptyStateComponent {
  @Input({ required: true }) title = '';
  @Input() message = '';
  /** Aclaración secundaria, en letra menor bajo las acciones. */
  @Input() note = '';
  @Input() icon?: LucideIconInput;
  @Input() tone: 'POSITIVE' | 'NEUTRAL' | 'ATTENTION' = 'NEUTRAL';
  /**
   * Versión reducida, para tarjetas y pestañas dentro de una ficha.
   *
   * `booleanAttribute` permite escribirlo como atributo suelto —`compact`—
   * igual que `disabled` o `required`, en lugar de obligar a `[compact]="true"`.
   */
  @Input({ transform: booleanAttribute }) compact = false;
}
