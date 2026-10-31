import { FriendlyPipe } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { formatDate } from '../shared/format';
import { PagerComponent, StatusBadgeComponent } from '../shared/ui';

export interface TenantRow {
  tenantId: string; name: string; legalName: string | null; rnc: string | null; status: string; createdAt: string;
  userCount: number; branchCount: number; suspendedAt: string | null;
  trial: { active: boolean; endsAt: string; daysRemaining: number } | null;
  subscription: { status: string; billingAuthority: string; plan: { code: string; name: string } | null } | null;
}

@Component({
  selector: 'adm-tenants',
  imports: [FriendlyPipe, FormsModule, RouterLink, PagerComponent, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Empresas</h1><p>Titular de la suscripción, estado de acceso y prueba. Solo consulta; los cambios pasan por solicitudes.</p></div></header>
    <form class="filters filters--two" (submit)="search($event)" role="search">
      <label class="field">Buscar <input name="search" [(ngModel)]="query" placeholder="Nombre, razón social, RNC o ID"></label>
      <label class="field">Estado <select name="status" [(ngModel)]="status"><option value="">Todos</option>
        <option value="ACTIVE">Activas</option><option value="SUSPENDED">Suspendidas</option><option value="INACTIVE">Inactivas</option><option value="EXPIRED">Vencidas</option></select></label>
      <button type="submit" class="btn btn-primary">Buscar</button>
    </form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table>
      <thead><tr><th>Empresa</th><th>Estado</th><th>Suscripción</th><th>Prueba</th><th>Usuarios</th><th>Alta</th></tr></thead>
      <tbody>
        @for (tenant of rows(); track tenant.tenantId) {
          <tr><td><a [routerLink]="['/empresas', tenant.tenantId]">{{ tenant.name }}</a><br><small class="muted">{{ tenant.legalName }} {{ tenant.rnc ? '· RNC ' + tenant.rnc : '' }}</small></td>
            <td><adm-status [status]="tenant.status" /></td>
            <td>{{ tenant.subscription?.plan?.name ?? '—' }}<br><small class="muted">{{ (tenant.subscription?.status ?? 'NONE') | friendly }} · {{ tenant.subscription?.billingAuthority | friendly }}</small></td>
            <td>{{ tenant.trial ? (tenant.trial.active ? tenant.trial.daysRemaining + ' días' : 'Vencida') : '—' }}</td>
            <td>{{ tenant.userCount }}</td><td>{{ date(tenant.createdAt) }}</td></tr>
        } @empty { <tr><td colspan="6" class="muted">{{ loading() ? 'Cargando…' : 'Sin resultados.' }}</td></tr> }
      </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class TenantsComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly rows = signal<TenantRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 25;
  protected readonly date = formatDate;
  protected query = '';
  protected status = '';
  ngOnInit(): void { void this.load(); }
  search(event: Event): void { event.preventDefault(); this.offset.set(0); void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try {
      const page = await this.api.get<{ items: TenantRow[]; total: number }>('/tenants', { search: this.query, status: this.status, limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total);
    } catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
