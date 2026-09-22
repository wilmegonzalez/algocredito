import { Component, Input } from '@angular/core';

/**
 * Acción que existe pero hoy no procede: se ve, no se pulsa y se lee por
 * qué. Sustituye al botón gris sin explicación.
 */
@Component({
  selector: 'app-blocked-action',
  standalone: true,
  template: `
    <span class="blocked-action">
      <button class="button secondary" [class.small]="small" type="button" disabled [attr.title]="reason">
        {{ label }} <span class="blocked-tag">No disponible</span>
      </button>
      <small>{{ reason }}</small>
    </span>
  `,
  styles: [`
    .blocked-action { display: grid; gap: 3px; max-width: 320px; }
    .blocked-tag { margin-left: 6px; padding: 1px 6px; border-radius: 99px; background: var(--bg-neutral-subtle); color: var(--text-neutral-muted); font-size: 10px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; }
    .blocked-action small { color: var(--text-neutral-muted); line-height: 1.4; }
  `]
})
export class BlockedActionComponent {
  @Input({ required: true }) label = '';
  @Input({ required: true }) reason = '';
  @Input() small = false;
}
