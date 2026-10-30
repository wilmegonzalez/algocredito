import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiService } from '../core/api.service';

interface Inspection { email: string; displayName: string; totpSecret: string; totpUri: string; enrollment: string }

/** Activación de un solo uso: el nuevo administrador fija su contraseña y su MFA. El token llega en el fragmento (#). */
@Component({
  selector: 'adm-activation',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="auth"><section class="card" style="width:min(520px,100%)">
      <h1>Activar cuenta del panel</h1>
      @if (done()) {
        <p class="notice">Cuenta activada. Ya puedes iniciar sesión.</p>
        <button type="button" class="btn btn-primary" (click)="goLogin()">Ir al inicio de sesión</button>
      } @else if (info(); as data) {
        <form class="stack" (submit)="complete($event)">
          <p>{{ data.displayName }} · <strong>{{ data.email }}</strong></p>
          <div class="notice">Agrega este factor en tu aplicación autenticadora (TOTP).<br>
            <span class="mono">{{ data.totpSecret }}</span></div>
          <p class="muted mono">{{ data.totpUri }}</p>
          <label class="field">Contraseña nueva (mín. 14, mayúscula, minúscula, número y símbolo)
            <input type="password" name="password" autocomplete="new-password" [(ngModel)]="password" required minlength="14"></label>
          <label class="field">Código de la aplicación <input name="code" inputmode="numeric" maxlength="6" [(ngModel)]="code" required></label>
          <button type="submit" class="btn btn-primary" [disabled]="busy() || password.length < 14 || code.length !== 6">Activar</button>
        </form>
      } @else if (!error()) { <p class="muted">Verificando enlace…</p> }
      @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    </section></main>`,
  styles: [`.auth{min-height:100vh;display:grid;place-items:center;padding:16px}`]
})
export class ActivationComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly router = inject(Router);
  protected readonly info = signal<Inspection | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly done = signal(false);
  protected password = '';
  protected code = '';
  private token = '';

  async ngOnInit(): Promise<void> {
    this.token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
    history.replaceState(null, '', '/activar');
    try { this.info.set(await this.api.post<Inspection>('/auth/activation/inspect', { token: this.token })); }
    catch (error) { this.error.set((error as Error).message); }
  }

  async complete(event: Event): Promise<void> {
    event.preventDefault();
    this.busy.set(true); this.error.set(null);
    try {
      await this.api.post('/auth/activation/complete', { token: this.token, password: this.password, enrollment: this.info()!.enrollment, code: this.code });
      this.done.set(true); this.info.set(null); this.password = '';
    } catch (error) { this.error.set((error as Error).message); } finally { this.busy.set(false); }
  }

  goLogin(): void { void this.router.navigate(['/login']); }
}
