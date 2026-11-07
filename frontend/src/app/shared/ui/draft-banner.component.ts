import { Component, EventEmitter, Input, Output } from '@angular/core';

/**
 * Aviso de borrador recuperado, encima del formulario.
 *
 * Dice de cuándo es y deja empezar de cero. La etiqueta «Borrador» aclara
 * que nada de esto se ha guardado en el sistema todavía.
 */
@Component({
  selector: 'app-draft-banner',
  standalone: true,
  host: { '[style.display]': "age ? 'block' : 'none'" },
  template: `
    @if (age) {
      <p class="draft-session-help">El borrador solo se conserva en esta pestaña durante la sesión. Recargar o cerrar sesión lo descarta.</p>
      <div class="draft-banner" role="status">
        <span class="draft-tag">Borrador</span>
        <span>Recuperamos lo que estabas capturando {{ age }}. Sigue donde lo dejaste o empieza de cero.</span>
        <button type="button" class="button ghost small" (click)="discard.emit()">Empezar de cero</button>
      </div>
    }
  `,
  styles: [`
    :host { display: block; grid-column: 1 / -1; }
    .draft-session-help { color: var(--text-muted); font-size: 12px; margin: 4px 0 8px; }
    .draft-banner { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding: 9px 12px; border: 1px dashed var(--border-warning-soft); border-radius: 10px; background: var(--bg-warning-subtle); color: var(--text-warning-strong); font-size: 12px; }
    .draft-tag { padding: 2px 7px; border-radius: 99px; background: var(--bg-warning-border); font-size: 10px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; }
    .draft-banner .button { margin-left: auto; }
  `]
})
export class DraftBannerComponent {
  @Input() age = '';
  @Output() readonly discard = new EventEmitter<void>();
}
