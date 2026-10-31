import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterOutlet } from '@angular/router';
import { PasskeysService, passkeyMessage } from './core/passkeys.service';
import { AuthService } from './core/auth.service';
import { DialogService } from './core/dialog.service';
import { ThemeService } from './core/theme.service';

/** Raíz: rutas más los diálogos globales (motivo, reautenticación) y avisos. */
@Component({
  selector: 'adm-root',
  imports: [RouterOutlet, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <router-outlet />
    <dialog class="modal" #reasonDialog (cancel)="cancelReason($event)" aria-labelledby="reason-title">
      @if (dialogs.reasonRequest(); as request) {
        <form (submit)="confirmReason($event)">
          <h2 id="reason-title">{{ request.title }}</h2>
          @if (request.message) { <p class="muted">{{ request.message }}</p> }
          <label class="field">Motivo (queda en la auditoría)
            <textarea name="reason" [(ngModel)]="reason" required [attr.minlength]="request.minLength ?? 10" maxlength="1000" autofocus></textarea>
          </label>
          <div class="dialog-actions">
            <button type="button" class="btn" (click)="closeReason(null)">Cancelar</button>
            <button type="submit" class="btn" [class.btn-danger]="request.danger" [class.btn-primary]="!request.danger"
              [disabled]="reason.trim().length < (request.minLength ?? 10)">{{ request.confirmLabel }}</button>
          </div>
        </form>
      }
    </dialog>
    <dialog class="modal" #reauthDialog (cancel)="cancelReauth($event)" aria-labelledby="reauth-title">
      <form (submit)="confirmReauth($event)">
        <h2 id="reauth-title">Confirma tu identidad</h2>
        @if(passkeys.supported){<button type="button" class="btn" [disabled]="busy()" (click)="confirmPasskey()">Confirmar con llave de acceso</button>}
        <p class="muted">También puedes usar tu contraseña y código autenticador.</p>
        <p class="muted">Esta acción es crítica. Escribe tu contraseña y un código nuevo de tu aplicación autenticadora.</p>
        <label class="field">Contraseña <input type="password" name="password" autocomplete="current-password" [(ngModel)]="password" required></label>
        <label class="field">Código MFA <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" [(ngModel)]="code" required></label>
        @if (reauthError()) { <p class="notice notice-danger" role="alert">{{ reauthError() }}</p> }
        <div class="dialog-actions">
          <button type="button" class="btn" (click)="finishReauth(false)">Cancelar</button>
          <button type="submit" class="btn btn-primary" [disabled]="busy() || !password || code.length !== 6">Confirmar</button>
        </div>
      </form>
    </dialog>
    @if (dialogs.toast(); as toast) {
      <div class="toast" role="status" [class.toast-error]="toast.kind === 'error'">{{ toast.text }}</div>
    }`,
  styles: [`.toast{position:fixed;right:16px;bottom:16px;max-width:min(420px,calc(100vw - 32px));padding:12px 14px;border-radius:10px;
    background:var(--success-soft);color:var(--success);border:1px solid var(--border);box-shadow:var(--shadow);z-index:20}
    .toast-error{background:var(--danger-soft);color:var(--danger)}`]
})
export class AppComponent {
  protected readonly dialogs = inject(DialogService);
  protected readonly passkeys = inject(PasskeysService);
  private readonly auth = inject(AuthService);
  private readonly reasonDialog = viewChild.required<ElementRef<HTMLDialogElement>>('reasonDialog');
  private readonly reauthDialog = viewChild.required<ElementRef<HTMLDialogElement>>('reauthDialog');
  protected reason = '';
  protected password = '';
  protected code = '';
  protected readonly busy = signal(false);
  protected readonly reauthError = signal<string | null>(null);

  constructor() {
    inject(ThemeService);
    effect(() => {
      const dialog = this.reasonDialog().nativeElement;
      if (this.dialogs.reasonRequest()) { this.reason = ''; if (!dialog.open) dialog.showModal(); } else if (dialog.open) dialog.close();
    });
    effect(() => {
      const dialog = this.reauthDialog().nativeElement;
      if (this.dialogs.reauthRequest()) { this.password = ''; this.code = ''; this.reauthError.set(null); if (!dialog.open) dialog.showModal(); }
      else if (dialog.open) dialog.close();
    });
  }

  confirmReason(event: Event): void { event.preventDefault(); this.closeReason(this.reason.trim()); }
  closeReason(value: string | null): void { this.dialogs.reasonRequest()?.resolve(value); }
  cancelReason(event: Event): void { event.preventDefault(); this.closeReason(null); }

  async confirmPasskey(): Promise<void> {
    this.busy.set(true);this.reauthError.set(null);
    try{await this.passkeys.reauth();this.finishReauth(true);}catch(e){this.reauthError.set(passkeyMessage(e));}finally{this.busy.set(false);}
  }
  async confirmReauth(event: Event): Promise<void> {
    event.preventDefault();
    this.busy.set(true); this.reauthError.set(null);
    try { await this.auth.reauth(this.password, this.code); this.finishReauth(true); }
    catch (error) { this.reauthError.set((error as Error).message); }
    finally { this.busy.set(false); }
  }
  finishReauth(ok: boolean): void { this.password = ''; this.code = ''; this.dialogs.reauthRequest()?.resolve(ok); }
  cancelReauth(event: Event): void { event.preventDefault(); this.finishReauth(false); }
}
