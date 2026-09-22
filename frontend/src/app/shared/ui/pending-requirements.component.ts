import { Component, Input } from '@angular/core';
import {
  LucideCircleAlert as CircleAlert,
  LucideCircleCheck as CircleCheck
} from '@lucide/angular';
import { IconComponent } from './icon.component';
import { requirementLabel } from '../utils/ui-language';

@Component({
  selector: 'app-pending-requirements',
  standalone: true,
  imports: [IconComponent],
  template: `
    <section class="requirements-panel" [class.complete]="!items.length" aria-live="polite">
      <lucide-icon [img]="items.length ? icons.CircleAlert : icons.CircleCheck" [size]="19" />
      <div>
        <strong>{{ heading }}</strong>
        @if (items.length) {
          <ul>
            @for (item of items; track item) {
              <li>{{ label(item) }}</li>
            }
          </ul>
        } @else {
          <p>{{ completeMessage }}</p>
        }
      </div>
    </section>
  `,
  styles: [`
    .requirements-panel {
      display: flex; align-items: flex-start; gap: 11px; padding: 13px 14px;
      border: 1px solid var(--border-warning-soft); border-radius: 11px; color: var(--text-warning-strong); background: var(--bg-warning-subtle);
    }
    .requirements-panel lucide-icon { flex: 0 0 auto; margin-top: 1px; }
    .requirements-panel div { display: grid; gap: 5px; min-width: 0; }
    .requirements-panel strong { font-size: 12px; line-height: 1.4; }
    .requirements-panel ul { display: grid; gap: 3px; margin: 0; padding-left: 18px; }
    .requirements-panel li, .requirements-panel p { margin: 0; font-size: 11px; line-height: 1.45; }
    .requirements-panel.complete { color: var(--text-accent-strong); border-color: var(--border-accent-border); background: var(--bg-accent-subtle); }
  `]
})
export class PendingRequirementsComponent {
  @Input() items: string[] = [];
  @Input() action = 'continuar';
  @Input() completeMessage = 'Todos los requisitos están completos.';
  readonly icons = { CircleAlert, CircleCheck };

  get heading(): string {
    return this.items.length
      ? `Faltan ${this.items.length} requisito${this.items.length === 1 ? '' : 's'} para ${this.action}.`
      : 'Requisitos completos';
  }

  label(value: string): string {
    return requirementLabel(value);
  }
}

