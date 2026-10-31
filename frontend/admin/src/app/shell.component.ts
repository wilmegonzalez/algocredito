import { roleLabel } from './shared/role-labels';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from './core/auth.service';
import { SessionStore } from './core/session.store';
import { ThemeService } from './core/theme.service';

const NAV = [
  { path: '/mi-acceso', label: 'Mi acceso', permission: '', icon: 'M12 3 4 7v5c0 5 8 9 8 9s8-4 8-9V7l-8-4 M9 12l2 2 4-4' },
  { path: '/', label: 'Inicio', icon: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z', permission: 'dashboard.view', exact: true },
  { path: '/empresas', label: 'Empresas', icon: 'M4 21V3h12v18 M16 9h4v12 M8 7h4 M8 11h4 M8 15h4', permission: 'tenants.view' },
  { path: '/usuarios', label: 'Usuarios', icon: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M17 4a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-4', permission: 'users.view' },
  { path: '/trials', label: 'Períodos de prueba', icon: 'M12 8v4l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18', permission: 'trials.view' },
  { path: '/suscripciones', label: 'Suscripciones', icon: 'M3 5h18v14H3z M3 10h18 M7 15h4', permission: 'subscriptions.view' },
  { path: '/solicitudes', label: 'Solicitudes', icon: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h4', permission: 'requests.view' },
  { path: '/instituciones', label: 'Instituciones representadas', icon: 'M3 10h18 M5 10v9 M10 10v9 M14 10v9 M19 10v9 M2 21h20 M3 6l9-4 9 4v4H3z', permission: 'institutions.view' },
  { path: '/ahorro', label: 'Elegibilidad de ahorro', icon: 'M4 7h16v12H4z M4 11h16 M8 15h3', permission: 'savings.view' },
  { path: '/seguridad', label: 'Seguridad', icon: 'M12 3 4 7v5c0 5 8 9 8 9s8-4 8-9V7l-8-4 M9 12l2 2 4-4', permission: 'security.view' },
  { path: '/auditoria', label: 'Auditoría', icon: 'M4 3h12l4 4v14H4z M8 11h8 M8 15h5', permission: 'audit.view' },
  { path: '/estado', label: 'Estado de plataforma', icon: 'M2 12h5l3-8 4 16 3-8h5', permission: 'platform.status.view' },
  { path: '/configuracion', label: 'Configuración', icon: 'M12 3v3 M12 18v3 M3 12h3 M18 12h3 M6 6l2 2 M16 16l2 2 M6 18l2-2 M16 8l2-2 M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8', permission: 'settings.view' }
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
      <div class="brand"><span class="mark" aria-hidden="true">A</span><span class="brand-text">AlgoCrédito <strong>Administración</strong></span></div>
      <span class="env" title="Panel privado de la plataforma">Privado</span>
      <span class="spacer"></span>
      <span class="who">{{ session.admin()?.displayName }} <small>{{ roles() }}</small></span>
      <button type="button" class="btn btn-sm" (click)="theme.cycle()" [attr.aria-label]="'Tema: ' + themeLabel()">Tema: {{ themeLabel() }}</button>
      <button type="button" class="btn btn-sm" (click)="logout()">Cerrar sesión</button>
    </header>
    <div class="layout">
      <nav id="adm-nav" class="nav" [class.open]="open()" aria-label="Navegación del panel">
        <div class="nav-heading">Centro de administración</div>
        @for (item of items(); track item.path) {
          <a [routerLink]="item.path" routerLinkActive="active" [routerLinkActiveOptions]="{ exact: !!item.exact }"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path [attr.d]="item.icon" /></svg><span>{{ item.label }}</span></a>
        }
      </nav>
      <main id="main" class="content" tabindex="-1"><router-outlet /></main>
    </div>`,
  styles: [`
    .skip{position:absolute;left:-999px;top:8px}.skip:focus{left:8px;z-index:30;background:var(--surface);padding:8px;border-radius:8px}
    .topbar{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:10px;padding:14px 24px;background:var(--admin-band);color:var(--admin-band-text)}
    .topbar .btn{background:transparent;color:var(--admin-band-text);border-color:var(--admin-band-muted)}
    .brand{display:flex;align-items:center;gap:8px;font-size:16px}.mark{display:grid;place-items:center;width:36px;height:36px;border-radius:11px;background:var(--accent);color:var(--on-accent);font-weight:800}
    .env{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;padding:2px 8px;border-radius:999px;border:1px solid var(--admin-band-muted);color:var(--admin-band-muted)}
    .spacer{flex:1}.who{font-size:13px;text-align:right}.who small{display:block;color:var(--admin-band-muted)}
    .menu{display:none}
    .layout{display:grid;grid-template-columns:252px minmax(0,1fr);min-height:calc(100vh - 72px)}
    .nav{display:flex;flex-direction:column;gap:5px;padding:22px 14px;border-right:1px solid var(--border);background:var(--surface)}
    .nav a{display:flex;align-items:center;gap:12px;padding:9px 12px;border-radius:8px;color:var(--text);text-decoration:none;font-weight:500}
    .nav-heading{font-size:9px;letter-spacing:.12em;text-transform:uppercase;color:var(--text-subtle);padding:0 12px 16px;font-weight:700}.nav a:hover{background:var(--surface-muted)}.nav a.active{background:var(--accent-soft);color:var(--accent-strong);font-weight:700}
    .content{padding:32px 36px;min-width:0;width:100%;max-width:1600px;margin:0 auto}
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
  protected readonly items = computed(() => NAV.filter((item) => (!item.permission || this.session.can(item.permission))));
  protected readonly roles = computed(() => (this.session.admin()?.roles ?? []).map(roleLabel).join(' · '));
  protected readonly themeLabel = computed(() => ({ system: 'sistema', light: 'claro', dark: 'oscuro' })[this.theme.theme()]);

  constructor() {
    this.router.events.subscribe((event) => { if (event instanceof NavigationEnd) this.open.set(false); });
  }

  async logout(): Promise<void> {
    await this.auth.logout().catch(() => undefined);
    await this.router.navigate(['/login']);
  }
}
