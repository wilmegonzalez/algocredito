import { Component, Input } from '@angular/core';
import type { FormErrorSummaryItem } from '../utils/form-validation';
import { shouldShowSummary } from '../utils/form-validation';

/**
 * Resumen superior de un formulario con varios campos inválidos. Cada
 * línea lleva al campo. Con un solo error no aparece.
 */
@Component({
  selector: 'app-form-error-summary',
  standalone: true,
  host: { '[style.display]': "visible ? 'block' : 'none'", '[style.grid-column]': "'1 / -1'" },
  template: `
    @if (visible) {
      <div class="form-error-summary" role="alert" aria-live="assertive">
        <strong>Hay {{ items.length }} campos por corregir</strong>
        <ul>
          @for (item of items; track item.name) {
            <li><button type="button" (click)="focus(item.name)">{{ item.label }}</button>: {{ item.message }}</li>
          }
        </ul>
      </div>
    }
  `,
  styles: [`
    :host { display: block; }
    .form-error-summary { grid-column: 1 / -1; display: grid; gap: 6px; padding: 11px 13px; border: 1px solid var(--border-danger-border); border-left: 4px solid var(--bg-danger-muted); border-radius: 10px; background: var(--bg-danger-subtle); color: var(--text-danger-muted); font-size: 12px; }
    .form-error-summary ul { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
    .form-error-summary button { padding: 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 750; text-decoration: underline; cursor: pointer; }
  `]
})
export class FormErrorSummaryComponent {
  @Input() items: FormErrorSummaryItem[] = [];
  /** Nodo del formulario, para enfocar el campo elegido. */
  @Input() root: ParentNode | null = null;

  get visible(): boolean {
    return shouldShowSummary(this.items);
  }

  focus(name: string): void {
    const control = this.root?.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
    if (!control) return;
    control.scrollIntoView({ block: 'center', behavior: 'smooth' });
    control.focus({ preventScroll: true });
  }
}
