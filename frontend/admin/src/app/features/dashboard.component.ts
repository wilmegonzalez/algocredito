import { FriendlyPipe, label } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { formatDateTime } from '../shared/format';

interface Dashboard {
  asOf: string;
  tenants: Record<string, number>;
  users: { usersInactive: number; usersMfaLocked: number; usersTotal: number };
  requests: { open: Array<{ status: string; type: string; count: number }>; pendingMfaResets: number };
  admin: { activeSessions: number; activeAdmins: number; denied24h: number };
  passwordRecoveries24h: number;
  recentActivity: Array<{ action: string; outcome: string; targetType: string | null; createdAt: string; actorName: string | null }>;
  services: { database: { status: string; appliedSchema?: number; expectedSchema?: number; schemaMatches?: boolean }; mail: string };
}

@Component({
  selector: 'adm-dashboard',
  imports: [FriendlyPipe, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Resumen de la plataforma</h1><p>Empresas, solicitudes y seguridad. Todo lo que necesita tu equipo para dar seguimiento.</p></div>
      <button type="button" class="btn" (click)="load()" [disabled]="loading()">Actualizar</button></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (data(); as d) {
      <p class="section-label">Panorama de empresas</p><section class="grid grid-kpi" aria-label="Empresas">
        <a class="card kpi" routerLink="/empresas"><strong>{{ d.tenants['tenants_total'] }}</strong><span>Empresas</span></a>
        <div class="card kpi"><strong>{{ d.tenants['tenants_active'] }}</strong><span>Activas</span></div>
        <div class="card kpi"><strong>{{ d.tenants['tenants_inactive'] }}</strong><span>Inactivas</span></div>
        <div class="card kpi"><strong>{{ d.tenants['tenants_suspended'] }}</strong><span>Suspendidas por plataforma</span></div>
        <a class="card kpi" routerLink="/trials"><strong>{{ d.tenants['trials_active'] }}</strong><span>Períodos de prueba activos ({{ d.tenants['trials_expiring_7d'] }} vencen en 7 días)</span></a>
        <div class="card kpi"><strong>{{ d.tenants['subscriptions_active'] }}</strong><span>Suscripciones activas</span></div>
        <div class="card kpi"><strong>{{ d.tenants['subscriptions_past_due'] }}</strong><span>Con pago pendiente</span></div>
        <a class="card kpi" routerLink="/instituciones"><strong>{{ d.tenants['institution_links_pending'] }}</strong><span>Instituciones en revisión</span></a>
      </section>
      <p class="section-label">Accesos y seguridad</p><section class="grid grid-kpi" aria-label="Usuarios y seguridad">
        <a class="card kpi" routerLink="/usuarios" [queryParams]="{ state: 'LOCKED' }"><strong>{{ d.users.usersMfaLocked }}</strong><span>Usuarios bloqueados (MFA)</span></a>
        <div class="card kpi"><strong>{{ d.users.usersInactive }}</strong><span>Usuarios desactivados</span></div>
        <a class="card kpi" routerLink="/solicitudes"><strong>{{ d.requests.pendingMfaResets }}</strong><span>Restablecimientos de autenticador</span></a>
        <div class="card kpi"><strong>{{ d.passwordRecoveries24h }}</strong><span>Recuperaciones (24 h)</span></div>
        <div class="card kpi"><strong>{{ d.admin.activeSessions }}</strong><span>Sesiones del panel activas</span></div>
        <div class="card kpi"><strong>{{ d.admin.denied24h }}</strong><span>Denegaciones (24 h)</span></div>
      </section>
      <section class="grid grid-2" style="margin-top:16px">
        <div class="card"><h2>Solicitudes abiertas</h2>
          @if (d.requests.open.length) {
            <ul>@for (item of d.requests.open; track item.type + item.status) { <li>{{ label(item.type) }} · {{ status(item.status) }}: <strong>{{ item.count }}</strong></li> }</ul>
          } @else { <p class="muted">No hay solicitudes abiertas.</p> }
        </div>
        <div class="card"><h2>Estado de servicios</h2>
          <dl class="kv"><dt>Base de datos</dt><dd>{{ d.services.database.status | friendly }} · estructura {{ d.services.database.appliedSchema }} (esperado {{ d.services.database.expectedSchema }})</dd>
            <dt>Correo de plataforma</dt><dd>{{ d.services.mail | friendly }}</dd><dt>Corte</dt><dd>{{ fmt(d.asOf) }}</dd></dl>
        </div>
      </section>
      <section class="card" style="margin-top:16px"><h2>Actividad reciente del panel</h2>
        <div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Acción</th><th>Resultado</th><th>Persona</th></tr></thead><tbody>
          @for (row of d.recentActivity; track $index) { <tr><td>{{ fmt(row.createdAt) }}</td><td>{{ row.action | friendly }}</td><td>{{ row.outcome | friendly }}</td><td>{{ row.actorName ?? '—' }}</td></tr> }
          @empty { <tr><td colspan="4" class="muted">Sin actividad.</td></tr> }
        </tbody></table></div>
      </section>
    } @else if (loading()) { <p class="muted" aria-busy="true">Cargando…</p> }`,
  styles: [`a.card{color:inherit;text-decoration:none}a.card:hover{border-color:var(--accent)}`]
})
export class DashboardComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly data = signal<Dashboard | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  ngOnInit(): void { void this.load(); }
  label(type: string): string { return label(type); }
  status(value: string): string { return label(value); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { this.data.set(await this.api.get<Dashboard>('/dashboard')); } catch (error) { this.error.set((error as Error).message); }
    finally { this.loading.set(false); }
  }
}
