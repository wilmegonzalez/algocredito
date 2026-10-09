import { Component, effect, inject } from '@angular/core';
import {
  LucideCircleAlert as CircleAlert,
  LucideX as X
} from '@lucide/angular';
import {
  ConfirmationService,
  type ConfirmationRequest
} from '../../core/confirmation.service';
import { IconComponent } from './icon.component';
import { AccessibleDialogDirective } from './accessible-dialog.directive';

@Component({
  selector: 'app-confirmation-outlet',
  standalone: true,
  imports: [IconComponent, AccessibleDialogDirective],
  template: `
    @if (confirmation.request(); as request) {
      <div class="confirm-backdrop" (mousedown)="backdrop($event)">
        <section class="confirm-dialog" role="alertdialog" aria-modal="true"
          aria-labelledby="confirmation-title" aria-describedby="confirmation-message">
          <button class="confirm-close" type="button" (click)="confirmation.cancel()" aria-label="Cerrar confirmación">
            <lucide-icon [img]="icons.X" [size]="18" />
          </button>
          <span class="confirm-icon" [class.danger]="request.tone === 'danger'">
            <lucide-icon [img]="icons.CircleAlert" [size]="24" />
          </span>
          <h2 id="confirmation-title">{{ request.title }}</h2>
          <p id="confirmation-message">{{ request.message }}</p>
          @if (request.summary?.length) {
            <dl class="confirm-summary" aria-label="Resumen de la operación">
              @for (row of request.summary; track row.label) {
                <div [class.emphasis]="row.emphasis"><dt>{{ row.label }}</dt><dd>{{ row.value }}</dd></div>
              }
            </dl>
          }
          @if (request.detail) { <div class="confirm-detail">{{ request.detail }}</div> }
          <!--
            El motivo se pide aquí, junto al resumen de lo que va a pasar: es
            lo único que permite escribirlo con sentido. En un rincón del
            formulario se rellenaba antes de saber qué se estaba confirmando,
            o se quedaba en blanco y el botón fallaba sin decir dónde.
          -->
          @if (request.reason; as reason) {
            <label class="confirm-reason">
              <span>{{ reason.label }}</span>
              <textarea
                #reasonField
                rows="3"
                [attr.placeholder]="reason.placeholder || null"
                [attr.maxlength]="reason.maxLength ?? 1000"
                [value]="reasonText"
                (input)="reasonText = reasonField.value"
              ></textarea>
              @if (reason.hint) { <small>{{ reason.hint }}</small> }
            </label>
          }
          <!--
            Reautenticación de una operación sensible: las mismas credenciales
            que pide MFA para sus acciones sensibles. Usuario visible y
            autocomplete estándar para que el gestor de contraseñas complete
            la contraseña y no la confunda con el código.
          -->
          @if (request.reauthentication; as reauth) {
            <div class="confirm-reauth" role="group" aria-label="Confirma tu identidad">
              <label class="confirm-reason">
                <span>Usuario</span>
                <input type="text" name="username" autocomplete="username" [value]="reauth.username" readonly>
              </label>
              <label class="confirm-reason">
                <span>Contraseña actual</span>
                <input #passwordField type="password" name="current-password" autocomplete="current-password"
                  maxlength="200" [value]="password" (input)="password = passwordField.value">
              </label>
              @if (reauth.mfaEnabled) {
                <label class="confirm-reason">
                  <span>Código TOTP</span>
                  <input #codeField type="text" name="one-time-code" autocomplete="one-time-code"
                    inputmode="numeric" maxlength="6" placeholder="6 dígitos"
                    [value]="totpCode" (input)="totpCode = codeField.value">
                </label>
              }
            </div>
          }
          <div class="confirm-actions">
            <button class="button secondary" type="button" (click)="confirmation.cancel()">{{ request.cancelLabel }}</button>
            <button class="button" [class.primary]="request.tone === 'primary'"
              [class.danger]="request.tone === 'danger'"
              type="button"
              [disabled]="!canConfirm(request)"
              [attr.title]="canConfirm(request) ? null : blockedHint(request)"
              (click)="submit(request)">{{ request.confirmLabel }}</button>
          </div>
        </section>
      </div>
    }
  `,
  styles: [`
    .confirm-backdrop { position: fixed; inset: 0; z-index: 220; display: grid; place-items: center; padding: 20px; background: rgba(9, 16, 12, .62); backdrop-filter: blur(3px); }
    .confirm-dialog { position: relative; width: min(100%, 460px); padding: 28px; border: 1px solid var(--border-neutral-border); border-radius: 18px; background: var(--bg-neutral-surface); box-shadow: 0 30px 90px rgba(8, 20, 13, .28); }
    .confirm-close { position: absolute; right: 17px; top: 17px; width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 9px; background: var(--bg-accent-subtle); color: var(--text-neutral-muted); cursor: pointer; }
    .confirm-icon { width: 48px; height: 48px; display: grid; place-items: center; border-radius: 14px; color: var(--text-accent-strong); background: var(--bg-accent-subtle); }
    .confirm-summary { display: grid; gap: 6px; margin: 12px 0 4px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--bg-neutral-subtle); }
    .confirm-summary div { display: flex; justify-content: space-between; gap: 14px; font-size: 12px; }
    .confirm-summary dt { color: var(--text-neutral-muted); }
    .confirm-summary dd { margin: 0; font-weight: 700; color: var(--text-neutral-strong); text-align: right; font-variant-numeric: tabular-nums; }
    .confirm-summary .emphasis dd { font-size: 14px; color: var(--text-accent-deep); }
    .confirm-icon.danger { color: var(--text-danger-muted); background: var(--bg-danger-subtle); }
    h2 { margin: 18px 42px 7px 0; color: var(--text-accent-deep); font: 700 20px/1.2 var(--font-display); letter-spacing: -.02em; }
    p { margin: 0; color: var(--text-neutral-muted); font-size: 12px; line-height: 1.6; }
    .confirm-detail { margin-top: 15px; padding: 13px 14px; border: 1px solid var(--border-neutral-border); border-radius: 11px; background: var(--bg-accent-surface); color: var(--text-accent-strong); font-size: 11px; font-weight: 650; line-height: 1.5; }
    .confirm-reason { display: grid; gap: 6px; margin-top: 18px; }
    .confirm-reason > span { color: var(--text-neutral-strong); font-size: 11px; font-weight: 800; letter-spacing: .04em; }
    .confirm-reason textarea { min-height: 74px; padding: 10px 12px; border: 1px solid var(--border-neutral-border); border-radius: 10px; background: var(--bg-neutral-surface); color: var(--text-accent-deep); font: inherit; font-size: 12px; resize: vertical; }
    .confirm-reason textarea:focus { outline: 2px solid var(--border-accent-muted); outline-offset: 1px; }
    .confirm-reauth { display: grid; gap: 4px; }
    .confirm-reason input { min-height: 40px; padding: 8px 12px; border: 1px solid var(--border-neutral-border); border-radius: 10px; background: var(--bg-neutral-surface); color: var(--text-accent-deep); font: inherit; font-size: 12px; }
    .confirm-reason input[readonly] { background: var(--bg-neutral-subtle); color: var(--text-neutral-muted); }
    .confirm-reason input:focus { outline: 2px solid var(--border-accent-muted); outline-offset: 1px; }
    .confirm-reason small { color: var(--text-neutral-muted); font-size: 11px; }
    .confirm-actions { display: flex; justify-content: flex-end; gap: 9px; margin-top: 24px; }
    .confirm-actions .button:disabled { opacity: .55; cursor: not-allowed; }
    @media (max-width: 520px) {
      .confirm-dialog { padding: 23px; }
      .confirm-actions { display: grid; grid-template-columns: 1fr; }
      .confirm-actions .button { width: 100%; }
    }
  `]
})
export class ConfirmationOutletComponent {
  readonly confirmation = inject(ConfirmationService);
  readonly icons = { CircleAlert, X };
  /** Lo escrito en el motivo. Se vacía con cada confirmación nueva. */
  reasonText = '';
  /** Credenciales de reautenticación: solo en memoria y se vacían siempre. */
  password = '';
  totpCode = '';

  constructor() {
    effect(() => {
      this.confirmation.request();
      this.reasonText = '';
      this.password = '';
      this.totpCode = '';
    });
  }

  submit(request: ConfirmationRequest): void {
    const credentials = request.reauthentication
      ? { password: this.password, totpCode: this.totpCode }
      : undefined;
    this.password = '';
    this.totpCode = '';
    this.confirmation.confirm(this.reasonText, credentials);
  }

  blockedHint(request: ConfirmationRequest): string {
    if (!this.reasonReady(request)) return 'Escribe el motivo para continuar';
    return 'Confirma tu identidad para continuar';
  }

  /**
   * Sin motivo suficiente no se puede confirmar.
   *
   * Se desactiva el botón en vez de dejar confirmar y fallar después: la
   * operación ya está decidida en este punto y el único obstáculo es un texto
   * que se escribe aquí mismo.
   */
  canConfirm(request: ConfirmationRequest): boolean {
    return this.reasonReady(request) && this.reauthenticationReady(request);
  }

  private reasonReady(request: ConfirmationRequest): boolean {
    if (!request.reason) return true;
    return this.reasonText.trim().length >= (request.reason.minLength ?? 3);
  }

  private reauthenticationReady(request: ConfirmationRequest): boolean {
    if (!request.reauthentication) return true;
    if (!this.password) return false;
    return !request.reauthentication.mfaEnabled || /^\d{6}$/.test(this.totpCode.trim());
  }

  backdrop(event: MouseEvent): void {
    if ((event.target as HTMLElement).classList.contains('confirm-backdrop')) {
      this.confirmation.cancel();
    }
  }
}
