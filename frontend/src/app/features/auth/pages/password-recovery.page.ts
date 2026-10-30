import { ChangeDetectionStrategy, Component, inject, signal, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { BrandService } from '../../../core/brand.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { AuthApiService } from '../data-access/auth-api.service';

/**
 * 178: recuperación de contraseña por correo. Sin token pide el correo y responde
 * igual exista o no la cuenta. Con el token del enlace (en el fragmento, que no
 * viaja al servidor ni a los registros de acceso) el titular elige su contraseña.
 */
@Component({
  standalone: true,
  imports: [FormsModule, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="recovery-shell">
      <section class="recovery-card" aria-labelledby="recovery-title">
        <h1 id="recovery-title">{{ token ? 'Elige una contraseña nueva' : 'Recupera tu contraseña' }}</h1>
        @if (!checked()) { <p role="status">Comprobando disponibilidad…</p> }
        @else if (!available()) {
          <p role="status">La recuperación por correo no está disponible. Contacta al responsable de tu empresa para recibir ayuda.</p>
        } @else if (done()) {
          <p role="status">{{ token ? 'Tu contraseña se cambió y se cerraron tus sesiones. Ya puedes ingresar.' : sentMessage }}</p>
          <a class="button primary" routerLink="/acceso">Ir al inicio de sesión</a>
        } @else if (token) {
          <form (submit)="complete($event)">
            <label>Contraseña nueva
              <input type="password" name="password" autocomplete="new-password" [(ngModel)]="password" required minlength="12"></label>
            <label>Confirma la contraseña
              <input type="password" name="confirm" autocomplete="new-password" [(ngModel)]="confirm" required minlength="12"></label>
            <p class="hint">Mínimo 12 caracteres con mayúscula, minúscula, número y símbolo (o la política más estricta de tus empresas).</p>
            @if (error()) { <div class="form-error" role="alert">{{ error() }}</div> }
            <button class="button primary" type="submit" [disabled]="busy() || password.length < 12 || password !== confirm">Guardar contraseña</button>
          </form>
        } @else {
          <form (submit)="request($event)">
            <p class="hint">Te enviaremos un enlace de un solo uso a tu correo registrado. Nadie de {{ appName() }} te pedirá tu contraseña.</p>
            <label>Correo electrónico
              <input type="email" name="email" autocomplete="email" [(ngModel)]="email" required></label>
            @if (error()) { <div class="form-error" role="alert">{{ error() }}</div> }
            <button class="button primary" type="submit" [disabled]="busy() || !email">Enviar enlace</button>
          </form>
        }
        <a class="back" routerLink="/acceso">Volver al inicio de sesión</a>
      </section>
    </main>`,
  styles: [`
    .recovery-shell { min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg-neutral-subtle); }
    .recovery-card { width: min(440px, 100%); display: flex; flex-direction: column; gap: 14px; padding: 24px; border-radius: 14px;
      background: var(--bg-neutral-surface); border: 1px solid var(--bg-neutral-border); }
    h1 { margin: 0; font-size: 22px; }
    form { display: flex; flex-direction: column; gap: 12px; }
    label { display: flex; flex-direction: column; gap: 6px; font-weight: 600; }
    input { min-height: 44px; padding: 8px 12px; border-radius: 10px; border: 1px solid var(--bg-neutral-border); font: inherit; }
    .hint { margin: 0; font-size: 14px; opacity: .8; }
    .back { font-size: 14px; }
  `]
})
export class PasswordRecoveryPage implements OnInit {
  private readonly api = inject(AuthApiService);
  protected readonly appName = inject(BrandService).appName;
  protected readonly token = this.readToken();
  protected readonly available = signal(false);
  protected readonly checked = signal(false);
  ngOnInit(): void {
    this.api.deploymentConfig().subscribe({
      next: config => { this.available.set(config.passwordRecoveryEnabled === true); this.checked.set(true); },
      error: () => this.checked.set(true)
    });
  }
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly sentMessage = 'Si el correo corresponde a una cuenta activa, recibirás un enlace en unos minutos. Revisa también la carpeta de correo no deseado.';
  protected email = '';
  protected password = '';
  protected confirm = '';

  private readToken(): string {
    const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
    // El token no se conserva en el historial ni en la barra de direcciones.
    if (token) history.replaceState(null, '', '/recuperar-contrasena');
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : '';
  }

  async request(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.available()) return;
    await this.run(() => firstValueFrom(this.api.requestPasswordRecovery(this.email.trim())), 'No se pudo enviar la solicitud.');
  }

  async complete(event: Event): Promise<void> {
    event.preventDefault();
    if (!this.available()) return;
    await this.run(() => firstValueFrom(this.api.completePasswordRecovery(this.token, this.password)), 'No se pudo cambiar la contraseña.');
  }

  private async run(work: () => Promise<unknown>, fallback: string): Promise<void> {
    this.busy.set(true); this.error.set(null);
    try { await work(); this.done.set(true); this.password = ''; this.confirm = ''; }
    catch (error) { this.error.set(apiErrorMessage(error, fallback)); }
    finally { this.busy.set(false); }
  }
}
