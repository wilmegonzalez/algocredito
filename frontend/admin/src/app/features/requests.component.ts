import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { REQUEST_LABELS, formatDateTime } from '../shared/format';
import { PagerComponent, StatusBadgeComponent } from '../shared/ui';

export interface RequestRow { id: string; type: string; status: string; tenantName: string | null; targetEmail: string | null;
  requestedByName: string; requestedAt: string; reviewerName: string | null; version: number }

@Component({
  selector: 'adm-requests',
  imports: [FormsModule, RouterLink, PagerComponent, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Solicitudes administrativas</h1><p>Quien solicita no aprueba ni ejecuta. Cada cambio queda en el historial.</p></div></header>
    <form class="filters" (submit)="search($event)">
      <label class="field">Estado <select name="status" [(ngModel)]="status"><option value="OPEN">Abiertas</option><option value="">Todas</option>
        <option value="PENDING">Pendiente</option><option value="IN_REVIEW">En revisión</option><option value="NEEDS_INFO">Requiere información</option>
        <option value="APPROVED">Aprobada</option><option value="EXECUTED">Ejecutada</option><option value="REJECTED">Rechazada</option><option value="CANCELED">Cancelada</option></select></label>
      <label class="field">Tipo <select name="type" [(ngModel)]="type"><option value="">Todos</option>
        @for (entry of types; track entry[0]) { <option [value]="entry[0]">{{ entry[1] }}</option> }</select></label>
      <label class="field row" style="flex-direction:row;align-items:center"><input type="checkbox" name="mine" [(ngModel)]="mine"> Solo mías</label>
      <button type="submit" class="btn btn-primary">Filtrar</button>
    </form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Tipo</th><th>Objetivo</th><th>Estado</th><th>Solicitó</th><th>Fecha</th></tr></thead><tbody>
      @for (r of rows(); track r.id) {
        <tr><td><a [routerLink]="['/solicitudes', r.id]">{{ label(r.type) }}</a></td><td>{{ r.targetEmail ?? r.tenantName ?? '—' }}</td>
          <td><adm-status [status]="r.status" /></td><td>{{ r.requestedByName }}</td><td>{{ fmt(r.requestedAt) }}</td></tr>
      } @empty { <tr><td colspan="5" class="muted">{{ loading() ? 'Cargando…' : 'Sin solicitudes.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class RequestsComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly types = Object.entries(REQUEST_LABELS);
  protected readonly rows = signal<RequestRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 25;
  protected readonly fmt = formatDateTime;
  protected status = 'OPEN'; protected type = ''; protected mine = false;
  ngOnInit(): void { void this.load(); }
  label(type: string): string { return REQUEST_LABELS[type] ?? type; }
  search(event: Event): void { event.preventDefault(); this.offset.set(0); void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { const page = await this.api.get<{ items: RequestRow[]; total: number }>('/requests', { status: this.status, type: this.type,
        mine: this.mine ? 'true' : undefined, limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total); }
    catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
