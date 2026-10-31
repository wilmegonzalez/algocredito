import { FriendlyPipe } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { formatDate } from '../shared/format';
import { PagerComponent } from '../shared/ui';

interface UserRow { id: string; name: string; email: string; username: string; isActive: boolean; createdAt: string;
  memberships: Array<{ tenantId: string; tenantName: string; role: string; isActive: boolean; mfaEnabled: boolean; mfaLocked: boolean }> }

@Component({
  selector: 'adm-users',
  imports: [FriendlyPipe, FormsModule, RouterLink, PagerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Usuarios</h1><p>Identidades de las empresas. Nunca se muestran contraseñas, secretos TOTP, códigos ni tokens.</p></div></header>
    <form class="filters" (submit)="search($event)" role="search">
      <label class="field">Buscar <input name="search" [(ngModel)]="query" placeholder="Correo, nombre, usuario o ID"></label>
      <label class="field">Referencia de empresa <input name="tenant" [(ngModel)]="tenantId" placeholder="Referencia opcional"></label>
      <label class="field">Estado <select name="state" [(ngModel)]="state"><option value="ALL">Todos</option><option value="LOCKED">Bloqueados</option>
        <option value="INACTIVE">Inactivos</option><option value="MFA_DISABLED">Sin MFA</option></select></label>
      <button type="submit" class="btn btn-primary">Buscar</button>
    </form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Usuario</th><th>Empresas</th><th>Estado</th><th>Alta</th></tr></thead><tbody>
      @for (user of rows(); track user.id) {
        <tr><td><a [routerLink]="['/usuarios', user.id]">{{ user.name }}</a><br><small class="muted">{{ user.email }}</small></td>
          <td>@for (m of user.memberships; track m.tenantId) { <div>{{ m.tenantName }} · {{ m.role | friendly }}{{ m.mfaLocked ? ' · bloqueado' : '' }}</div> }</td>
          <td>{{ user.isActive ? 'Activo' : 'Desactivado' }}</td><td>{{ date(user.createdAt) }}</td></tr>
      } @empty { <tr><td colspan="4" class="muted">{{ loading() ? 'Cargando…' : 'Sin resultados.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class UsersComponent implements OnInit {
  readonly stateParam = input<string | undefined>(undefined, { alias: 'state' });
  private readonly api = inject(ApiService);
  protected readonly rows = signal<UserRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 25;
  protected readonly date = formatDate;
  protected query = ''; protected tenantId = ''; protected state = 'ALL';
  ngOnInit(): void { if (this.stateParam()) this.state = this.stateParam()!; void this.load(); }
  search(event: Event): void { event.preventDefault(); this.offset.set(0); void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try {
      const page = await this.api.get<{ items: UserRow[]; total: number }>('/users', { search: this.query, tenantId: this.tenantId.trim(), state: this.state, limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total);
    } catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
