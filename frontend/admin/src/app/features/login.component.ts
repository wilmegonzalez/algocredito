import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth.service';

@Component({
  selector: 'adm-login',
  imports: [FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="auth">
      <section class="card auth-card" aria-labelledby="login-title">
        <div class="brand"><span class="mark" aria-hidden="true">A</span><div><h1 id="login-title">AlgoCrédito Admin</h1>
          <p class="muted">Panel privado de la plataforma. Las cuentas de empresas no tienen acceso.</p></div></div>
        @if (expired()) { <p class="notice notice-warning" role="status">Tu sesión terminó. Inicia sesión de nuevo.</p> }
        @if (stage() === 'password') {
          <form class="stack" (submit)="submitPassword($event)">
            <label class="field">Correo <input type="email" name="email" autocomplete="username" [(ngModel)]="email" required></label>
            <label class="field">Contraseña <input type="password" name="password" autocomplete="current-password" [(ngModel)]="password" required></label>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !email || !password">Continuar</button>
          </form>
        } @else {
          <form class="stack" (submit)="submitCode($event)">
            <p>Escribe el código de 6 dígitos de tu aplicación autenticadora.</p>
            <label class="field">Código MFA <input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" [(ngModel)]="code" required autofocus></label>
            <div class="row">
              <button type="button" class="btn" (click)="restart()">Volver</button>
              <button type="submit" class="btn btn-primary" [disabled]="busy() || code.length !== 6">Ingresar</button>
            </div>
          </form>
        }
        @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
      </section>
    </main>`,
  styles: [`.auth{min-height:100vh;display:grid;place-items:center;padding:16px}.auth-card{width:min(420px,100%)}
    .brand{display:flex;gap:12px;align-items:flex-start;margin-bottom:16px}.brand h1{margin:0;font-size:20px}.brand p{margin:4px 0 0;font-size:13px}
    .mark{display:grid;place-items:center;flex:none;width:36px;height:36px;border-radius:9px;background:var(--accent);color:var(--on-accent);font-weight:800}
    .stack .btn-primary{width:100%}`]
})
export class LoginComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly expired = input<string | undefined>();
  protected readonly stage = signal<'password' | 'code'>('password');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected email = '';
  protected password = '';
  protected code = '';

  async submitPassword(event: Event): Promise<void> {
    event.preventDefault();
    await this.attempt(async () => { await this.auth.login(this.email.trim(), this.password); this.password = ''; this.stage.set('code'); });
  }

  async submitCode(event: Event): Promise<void> {
    event.preventDefault();
    await this.attempt(async () => { await this.auth.verifyMfa(this.code); await this.router.navigate(['/']); });
  }

  restart(): void { this.stage.set('password'); this.code = ''; this.error.set(null); }

  private async attempt(work: () => Promise<void>): Promise<void> {
    this.busy.set(true); this.error.set(null);
    try { await work(); } catch (error) {
      this.error.set((error as Error).message);
      if ((error as { code?: string }).code === 'ADMIN_SESSION_EXPIRED') this.restart();
    } finally { this.busy.set(false); }
  }
}
