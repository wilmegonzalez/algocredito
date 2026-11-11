import { Component, EventEmitter, Input, Output } from '@angular/core';
import { RouterLink } from '@angular/router';
import { StatusBadgeComponent, type StatusTone } from './status-badge.component';

/**
 * Estado + motivo + siguiente paso + acción, para los flujos importantes.
 *
 * Quien abre un préstamo, una jornada o un traslado tiene que saber en qué
 * punto está, por qué (cuando lo hay) y qué toca ahora. Si la acción no
 * procede, se enseña bloqueada con su motivo: un botón gris a secas obliga
 * a adivinar.
 */
export interface WorkflowAction {
  label: string;
  /** Ruta a la pantalla donde se hace, o vacío para emitir `act`. */
  route?: string;
  query?: Record<string, string>;
  /** Presente cuando la acción existe pero hoy no procede. */
  blockedReason?: string;
  code?: string;
}

@Component({
  selector: 'app-workflow-status',
  standalone: true,
  imports: [RouterLink, StatusBadgeComponent],
  template: `
    <section class="workflow-status" [attr.data-tone]="tone">
      @if (showStatus) {
        <div class="workflow-row">
          <span class="workflow-label">Estado</span>
          <app-status-badge [value]="status" [label]="statusLabel" [tone]="statusTone" />
        </div>
      }
      @if (reason) {
        <div class="workflow-row">
          <span class="workflow-label">Motivo</span>
          <span class="workflow-text">{{ reason }}</span>
        </div>
      }
      @if (waiting) {
        <div class="workflow-row">
          <span class="workflow-label">Esperando</span>
          <span class="workflow-text">{{ waiting }}</span>
        </div>
      }
      @if (nextStep) {
        <div class="workflow-row">
          <span class="workflow-label">Siguiente paso</span>
          <span class="workflow-text">{{ nextStep }}</span>
        </div>
      }
      @if (action) {
        <div class="workflow-row workflow-action">
          @if (action.blockedReason) {
            <span class="blocked">
              <button class="button secondary small" type="button" disabled [attr.title]="action.blockedReason">
                {{ action.label }} · No disponible
              </button>
              <small>{{ action.blockedReason }}</small>
            </span>
          } @else if (action.route) {
            <a class="button primary small" [routerLink]="action.route" [queryParams]="action.query ?? {}">{{ action.label }}</a>
          } @else {
            <button class="button primary small" type="button" (click)="act.emit(action.code ?? action.label)">{{ action.label }}</button>
          }
        </div>
      }
    </section>
  `,
  styles: [`
    :host { display: block; }
    .workflow-status { display: grid; gap: 8px; padding: 12px 14px; border: 1px solid var(--border); border-left: 4px solid var(--border-accent-muted); border-radius: 12px; background: var(--bg-neutral-surface); }
    .workflow-status[data-tone="WARNING"] { border-left-color: var(--bg-warning-muted); }
    .workflow-status[data-tone="NEGATIVE"] { border-left-color: var(--bg-danger-muted); }
    .workflow-status[data-tone="NEUTRAL"] { border-left-color: var(--border-neutral-soft); }
    .workflow-row { display: grid; grid-template-columns: 110px minmax(0, 1fr); gap: 10px; align-items: baseline; }
    .workflow-label { color: var(--text-neutral-muted); font-size: 11px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; }
    .workflow-text { font-size: 13px; color: var(--text-neutral-strong); line-height: 1.45; }
    .workflow-action { grid-template-columns: 110px minmax(0, 1fr); }
    .workflow-action > * { grid-column: 2; justify-self: start; }
    .blocked { display: grid; gap: 4px; max-width: 420px; }
    .blocked small { color: var(--text-neutral-muted); line-height: 1.4; }
    @media (max-width: 520px) {
      .workflow-row, .workflow-action { grid-template-columns: 1fr; gap: 3px; }
      .workflow-action > * { grid-column: 1; }
    }
  `]
})
export class WorkflowStatusComponent {
  /** Código del estado (se traduce) o vacío si se usa `statusLabel`. */
  @Input() status = '';
  /** Falso cuando la pantalla ya enseña el estado junto al título: no se nombra dos veces. */
  @Input() showStatus = true;
  @Input() statusLabel = '';
  @Input() statusTone: StatusTone | null = null;
  /** Tono del bloque: el de la situación, no el del estado. */
  @Input() tone: StatusTone = 'INFO';
  @Input() reason = '';
  @Input() waiting = '';
  @Input() nextStep = '';
  @Input() action: WorkflowAction | null = null;
  @Output() readonly act = new EventEmitter<string>();
}
