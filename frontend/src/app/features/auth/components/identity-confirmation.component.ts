import { ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { firstValueFrom } from 'rxjs';
import { PasskeysApiService } from '../data-access/passkeys-api.service';
import { isPasskeyCancellation, passkeyErrorMessage } from '../data-access/passkey-errors';

/**
 * Cómo puede confirmar su identidad el usuario.
 *
 * - `PASSWORD_TOTP`: solo contraseña + código TOTP. Es lo único que acepta el
 *   backend para registrar la primera passkey.
 * - `PASSKEY_PREFERRED`: passkey como opción principal; contraseña + TOTP
 *   queda plegada como alternativa.
 */
export type IdentityConfirmationMode = 'PASSWORD_TOTP' | 'PASSKEY_PREFERRED';
/** Método con el que quedó confirmada la identidad. */
export type IdentityConfirmationMethod = 'PASSKEY' | 'PASSWORD_TOTP';

/**
 * Confirmación de identidad reciente (step-up) para acciones sensibles.
 *
 * Es solo el contenido: lo aloja el diálogo de quien la necesita, así puede
 * ser un paso dentro de un flujo más largo (agregar passkey) o un diálogo por
 * sí mismo (renombrar, eliminar). La política la decide el backend; esto solo
 * ejecuta el método elegido y avisa cuando quedó confirmada.
 */
@Component({
  selector: 'app-identity-confirmation',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="identity-confirmation">
      <p class="identity-intro">{{ intro || defaultIntro }}</p>

      @if (error) { <p class="form-error" role="alert">{{ error }}</p> }

      @if (mode === 'PASSKEY_PREFERRED' && !showPassword) {
        <!-- La passkey es la vía recomendada: una sola acción principal. Cerrar sigue disponible (X / Escape). -->
        <button type="button" class="button primary identity-passkey" [disabled]="busy" (click)="confirmWithPasskey()">
          {{ waitingPasskey ? 'Esperando tu passkey…' : 'Confirmar con passkey' }}
        </button>
        <div class="identity-divider" aria-hidden="true"><span>o</span></div>
        <button type="button" class="identity-switch" [disabled]="busy" (click)="usePassword()">
          Usar contraseña y código TOTP
        </button>
      } @else {
        <form class="identity-form" (ngSubmit)="confirmWithPassword()">
          <label for="identity-username">Usuario
            <input id="identity-username" type="text" name="username" autocomplete="username"
              [value]="username" readonly>
          </label>
          <label for="identity-password">Contraseña actual
            <input id="identity-password" type="password" name="identity-password" [(ngModel)]="password"
              autocomplete="current-password" required [disabled]="busy">
          </label>
          <label for="identity-totp-code">Código TOTP
            <input id="identity-totp-code" type="text" name="totpCode" [(ngModel)]="code" autocomplete="one-time-code" inputmode="numeric"
              pattern="[0-9]{6}" maxlength="6" required [disabled]="busy" placeholder="6 dígitos">
          </label>
          <div class="identity-actions">
            @if (mode === 'PASSKEY_PREFERRED') {
              <button type="button" class="button secondary" [disabled]="busy" (click)="showPassword = false">Volver</button>
            } @else {
              <button type="button" class="button secondary" [disabled]="busy" (click)="cancelled.emit()">Cancelar</button>
            }
            <button type="submit" class="button primary" [disabled]="busy || !password || !validCode">
              {{ busy ? 'Confirmando…' : 'Continuar' }}
            </button>
          </div>
        </form>
      }
    </div>
  `,
  styles: [`
    :host { display: block; }
    .identity-confirmation { display: grid; gap: 14px; }
    .identity-intro { margin: 0; color: var(--text-neutral-muted); font-size: 12px; line-height: 1.55; }
    .identity-form { display: grid; gap: 14px; }
    .identity-form label { display: grid; gap: 7px; color: var(--text-neutral-strong); font-size: 11px; font-weight: 800; }
    .identity-form input { width: 100%; height: 44px; padding: 0 12px; border: 1px solid var(--border-neutral-border); border-radius: 10px; color: var(--text-accent-deep); background: var(--bg-neutral-surface); outline: 0; }
    .identity-form input:focus { border-color: var(--border-accent-muted); box-shadow: 0 0 0 3px rgba(63, 180, 109, .1); }
    .identity-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
    .identity-passkey { width: 100%; justify-content: center; }
    .identity-divider { display: flex; align-items: center; gap: 10px; color: var(--text-neutral-muted); font-size: 11px; }
    .identity-divider::before, .identity-divider::after { content: ''; flex: 1; height: 1px; background: var(--border); }
    .identity-switch { justify-self: center; padding: 6px 8px; border: 0; border-radius: 8px; background: transparent; color: var(--text-accent-strong); font-size: 12px; font-weight: 700; cursor: pointer; }
    .identity-switch:hover:not([disabled]) { background: var(--bg-accent-subtle); }
    .identity-switch:focus-visible { outline: 2px solid var(--border-accent-strong); outline-offset: 1px; }
    .identity-switch[disabled] { opacity: .5; cursor: not-allowed; }
    @media (max-width: 520px) { .identity-actions .button { flex: 1 1 auto; } }
  `]
})
export class IdentityConfirmationComponent implements OnInit {
  private readonly api = inject(PasskeysApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() username = '';
  @Input() mode: IdentityConfirmationMode = 'PASSKEY_PREFERRED';
  /** Texto propio del flujo; si falta, se usa uno genérico. */
  @Input() intro = '';
  @Input() passkeysSupported = true;
  @Output() readonly confirmed = new EventEmitter<IdentityConfirmationMethod>();
  @Output() readonly cancelled = new EventEmitter<void>();

  showPassword = false;
  busy = false;
  waitingPasskey = false;
  error = '';
  password = '';
  code = '';

  get defaultIntro(): string {
    return this.mode === 'PASSWORD_TOTP' || this.showPassword
      ? 'Por seguridad, confirma tu contraseña y el código de tu aplicación de autenticación.'
      : 'Usa una de tus passkeys para continuar.';
  }

  get validCode(): boolean { return /^[0-9]{6}$/.test(this.code); }

  ngOnInit(): void {
    // Sin soporte en este navegador no tiene sentido ofrecer la passkey primero.
    if (!this.passkeysSupported) this.showPassword = true;
  }

  usePassword(): void { this.showPassword = true; this.error = ''; }

  async confirmWithPasskey(): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.waitingPasskey = true; this.error = '';
    try {
      await this.api.reauthenticateWithPasskey();
      this.confirmed.emit('PASSKEY');
    } catch (error) {
      this.error = isPasskeyCancellation(error)
        ? 'No se completó la verificación con passkey.'
        : passkeyErrorMessage(error, 'No se pudo verificar tu identidad. Intenta nuevamente.');
    } finally {
      this.busy = false; this.waitingPasskey = false; this.cdr.markForCheck();
    }
  }

  async confirmWithPassword(): Promise<void> {
    if (this.busy || !this.password || !this.validCode) return;
    const password = this.password, code = this.code;
    // Los secretos no se quedan en memoria del componente más de lo necesario.
    this.password = ''; this.code = '';
    this.busy = true; this.error = '';
    try {
      await firstValueFrom(this.api.reauthenticate(password, code));
      this.confirmed.emit('PASSWORD_TOTP');
    } catch (error) {
      this.error = passkeyErrorMessage(error, 'No se pudo confirmar tu identidad. Intenta nuevamente.');
    } finally {
      this.busy = false; this.cdr.markForCheck();
    }
  }
}
