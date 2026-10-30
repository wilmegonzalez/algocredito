import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from './core/auth.service';
import { SessionStore } from './core/session.store';
import { ThemeService } from './core/theme.service';

const NAV = [
  { path: '/', label: 'Dashboard', permission: 'dashboard.view', exact: true },
  { path: '/empresas', label: 'Empresas', permission: 'tenants.view' },
  { path: '/usuarios', label: 'Usuarios', permission: 'users.view' },
  { path: '/trials', label: 'Trials', permission: 'trials.view' },
  { path: '/suscripciones', label: 'Suscripciones', permission: 'subscriptions.view' },
  { path: '/solicitudes', label: 'Solicitudes', permission: 'requests.view' },
  { path: '/instituciones', label: 'Instituciones representadas', permission: 'institutions.view' },
  { path: '/seguridad', label: 'Seguridad', permission: 'security.view' },
  { path: '/auditoria', label: 'Auditoría', permission: 'audit.view' },
  { path: '/estado', label: 'Estado de plataforma', permission: 'platform.status.view' },
  { path: '/configuracion', label: 'Configuración', permission: 'settings.view' }
];

@Component({
  selector: 'adm-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a class="skip" href="#main">Saltar al contenido</a>
    <header class="topbar">
      <button type="button" class="btn btn-ghost menu" (click)="open.set(!open())" [attr.aria-expanded]="open()" aria-controls="adm-nav">
        <span aria-hidden="true">☰</span><span class="sr-only">Menú</span>
      </button>
      <div class="brand"><span class="mark" aria-hidden="true">A</span><span class="brand-text">AlgoCrédito <strong>Admin</strong></span></div>
      <span class="env" title="Panel privado de la plataforma">Privado</span>
      <span class="spacer"></span>
      <span class="who">{{ session.admin()?.displayName }} <small>{{ roles() }}</small></span>
      <button type="button" class="btn btn-sm" (click)="theme.cycle()" [attr.aria-label]="'Tema: ' + themeLabel()">Tema: {{ themeLabel() }}</button>
      <button type="button" class="btn btn-sm" (click)="logout()">Cerrar sesión</button>
    </header>
    <div class="layout">
      <nav id="adm-nav" class="nav" [class.open]="open()" aria-label="Navegación del panel">
        @for (item of items(); track item.path) {
          <a [routerLink]="item.path" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: !!item.exact }">{{ item.label }}</a>
        }
      </nav>
      <main id="main" class="content" tabindex="-1"><router-outlet /></main>
    </div>`,
  styles: [`
    .skip{position:absolute;left:-999px;top:8px}.skip:focus{left:8px;z-index:30;background:var(--surface);padding:8px;border-radius:8px}
    .topbar{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:10px;padding:8px 16px;background:var(--admin-band);color:var(--admin-band-text)}
    .topbar .btn{background:transparent;color:var(--admin-band-text);border-color:var(--admin-band-muted)}
    .brand{display:flex;align-items:center;gap:8px;font-size:16px}.mark{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;background:var(--accent);color:var(--on-accent);font-weight:800}
    .env{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;padding:2px 8px;border-radius:999px;border:1px solid var(--admin-band-muted);color:var(--admin-band-muted)}
    .spacer{flex:1}.who{font-size:13px;text-align:right}.who small{display:block;color:var(--admin-band-muted)}
    .menu{display:none}
    .layout{display:grid;grid-template-columns:240px 1fr;min-height:calc(100vh - 56px)}
    .nav{display:flex;flex-direction:column;gap:2px;padding:12px;border-right:1px solid var(--border);background:var(--surface)}
    .nav a{display:block;padding:9px 12px;border-radius:8px;color:var(--text);text-decoration:none;font-weight:500}
    .nav a:hover{background:var(--surface-muted)}.nav a.active{background:var(--accent-soft);color:var(--accent-strong);font-weight:700}
    .content{padding:24px;min-width:0;max-width:1400px}
    @media (max-width:900px){.menu{display:inline-flex}.layout{grid-template-columns:1fr}.nav{display:none;border-right:0;border-bottom:1px solid var(--border)}
      .nav.open{display:flex}.who{display:none}.env{display:none}.content{padding:16px}}
    @media (max-width:640px){.topbar{gap:6px;padding:8px}.brand-text{display:none}.topbar .btn{padding:4px 8px;font-size:12px}}
  `]
})
export class ShellComponent {
  protected readonly session = inject(SessionStore);
  protected readonly theme = inject(ThemeService);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  protected readonly open = signal(false);
  protected readonly items = computed(() => NAV.filter((item) => this.session.can(item.permission)));
  protected readonly roles = computed(() => (this.session.admin()?.roles ?? []).join(' · '));
  protected readonly themeLabel = computed(() => ({ system: 'sistema', light: 'claro', dark: 'oscuro' })[this.theme.theme()]);

  constructor() {
    this.router.events.subscribe((event) => { if (event instanceof NavigationEnd) this.open.set(false); });
  }

  async logout(): Promise<void> {
    await this.auth.logout().catch(() => undefined);
    await this.router.navigate(['/login']);
  }
}
