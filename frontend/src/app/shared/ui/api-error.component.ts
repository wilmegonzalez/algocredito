import { Component, Input, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LucideCircleAlert as CircleAlert } from '@lucide/angular';
import { IconComponent } from './icon.component';
import { SessionService } from '../../core/session.service';
import { apiErrorPresentation, presentationForMessage, type ApiErrorPresentation } from '../utils/ui-error';

/**
 * Bloque de error de una operación.
 *
 * Dice qué no se pudo hacer, por qué (en lista cuando hay varios
 * pendientes) y ofrece el paso que lo resuelve. Nunca códigos ni texto
 * técnico: eso ya lo filtró el catálogo. El permiso que falta solo se
 * enseña a quien administra roles: es lo que necesita para concederlo.
 */
@Component({
  selector: 'app-api-error',
  standalone: true,
  imports: [RouterLink, IconComponent],
  template: `
    @if (view; as error) {
      <div class="api-error" role="alert" [class.with-title]="error.title">
        <lucide-icon [img]="icons.CircleAlert" [size]="18" />
        <div class="api-error-body">
          @if (error.title) { <strong>{{ error.title }}</strong> }
          <p>{{ error.message }}</p>
          @if (error.items.length) {
            <ul>
              @for (item of error.items; track item) { <li>{{ item }}</li> }
            </ul>
          }
          @if (error.code || error.reference || (error.permissions.length && canSeePermissions)) {
            <details class="api-error-diagnostics">
              <summary>Detalles para soporte</summary>
              @if (error.code) { <small>Código: {{ error.code }}</small> }
              @if (error.reference) { <small>Referencia: {{ error.reference }}</small> }
              @if (error.permissions.length && canSeePermissions) {
                <small>Permiso requerido: {{ error.permissions.join(' o ') }}</small>
              }
            </details>
          }
        </div>
        @if (error.action) {
          <a class="button secondary small" [routerLink]="error.action.route" [queryParams]="error.action.query ?? {}">{{ error.action.label }}</a>
        }
      </div>
    }
  `,
  styles: [`
    :host { display: block; }
    .api-error {
      display: flex; align-items: flex-start; gap: 10px; padding: 11px 13px;
      border: 1px solid var(--border-danger-border); border-left: 4px solid var(--bg-danger-muted); border-radius: 10px;
      background: var(--bg-danger-subtle); color: var(--text-danger-muted); font-size: .8125rem; line-height: 1.5;
    }
    .api-error lucide-icon { flex: 0 0 auto; margin-top: 1px; }
    .api-error-body { flex: 1; min-width: 0; display: grid; gap: 4px; }
    .api-error-body strong { font-size: 13px; }
    .api-error-body p { margin: 0; overflow-wrap: anywhere; }
    .api-error-body ul { margin: 0; padding-left: 18px; display: grid; gap: 2px; }
    .api-error-diagnostics { margin-top: 4px; color: var(--text-neutral-muted); }
    .api-error-diagnostics summary { cursor: pointer; font-size: .75rem; }
    .api-error-diagnostics small { display: block; margin-top: 4px; overflow-wrap: anywhere; }
    .api-error-diagnostics summary:focus-visible { outline: 2px solid var(--text-accent-strong); outline-offset: 3px; }
    .api-error .button { flex: 0 1 auto; align-self: center; }
    @media (max-width: 520px) {
      .api-error { flex-wrap: wrap; }
      .api-error .button { width: 100%; }
    }
  `]
})
export class ApiErrorComponent {
  private readonly session = inject(SessionService);
  private presentation: ApiErrorPresentation | null = null;
  readonly icons = { CircleAlert };

  /** El error tal como llegó del interceptor, o un mensaje ya legible. */
  @Input() set error(value: unknown) {
    if (!value) { this.presentation = null; return; }
    // Un texto que salió de `apiErrorMessage` conserva su código y acción.
    this.presentation = typeof value === 'string'
      ? presentationForMessage(value) ?? { code: '', title: '', message: value, items: [], action: null, permissions: [], reference: '' }
      : apiErrorPresentation(value, this.fallback);
  }
  @Input() fallback = 'No pudimos completar la operación.';

  get view(): ApiErrorPresentation | null {
    return this.presentation;
  }

  /** Quien administra roles ve el permiso que falta; el resto, no. */
  get canSeePermissions(): boolean {
    const current = this.session.session();
    return current?.isTenantOwner === true || this.session.hasPermission('roles.manage') || this.session.hasPermission('team.manage');
  }
}
