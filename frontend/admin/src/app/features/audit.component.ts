import { FriendlyPipe, LABELS, textValue } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { formatDateTime } from '../shared/format';
import { PagerComponent, StatusBadgeComponent } from '../shared/ui';

interface AuditRow { id: string; action: string; outcome: string; targetType?: string | null; targetId?: string | null; tenantId: string | null;
  reason: string | null; createdAt: string; actorName?: string | null; actorEmail?: string | null; clientId?: string; actorId?: string | null; ip?: string | null }

@Component({
  selector: 'adm-audit',
  imports: [FriendlyPipe, FormsModule, PagerComponent, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Auditoría</h1><p>Bitácora de solo añadir del panel y rastro de la API interna de plataforma.</p></div></header>
    <form class="filters" (submit)="search($event)">
      <label class="field">Fuente <select name="source" [(ngModel)]="source"><option value="ADMIN">Panel</option><option value="INTERNAL_PLATFORM">API interna</option></select></label>
      <label class="field">Acción <select name="action" [(ngModel)]="action"><option value="">Todas las acciones</option>@for(option of actions;track option[0]){<option [value]="option[0]">{{option[1]}}</option>}</select></label>
      <label class="field">Resultado <select name="outcome" [(ngModel)]="outcome"><option value="">Todos</option><option value="SUCCESS">Éxito</option><option value="DENIED">Denegado</option><option value="FAILURE">Fallo</option></select></label>
      <button type="submit" class="btn btn-primary">Filtrar</button>
    </form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Acción</th><th>Resultado</th><th>Persona</th><th>Objetivo</th><th>Motivo</th></tr></thead><tbody>
      @for (r of rows(); track r.id) { <tr><td>{{ fmt(r.createdAt) }}</td><td>{{ r.action | friendly }}</td><td><adm-status [status]="r.outcome" /></td>
        <td>{{ r.actorName ?? r.actorId ?? r.clientId ?? '—' }}</td><td class="mono">{{ r.targetType | friendly }} {{ r.targetId ?? r.tenantId ?? '' }}</td><td>{{ r.reason ? reasonText(r.reason) : '' }}</td></tr> }
      @empty { <tr><td colspan="6" class="muted">{{ loading() ? 'Cargando…' : 'Sin eventos.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class AuditComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly rows = signal<AuditRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 50;
  protected readonly fmt = formatDateTime;
  protected readonly reasonText = textValue;
  protected readonly actions = Object.entries(LABELS).filter(([key]) => /^(ADMIN_|PLATFORM_|INSTITUTION_LINK_|USER_SESSIONS_|USER_PASSWORD_)/.test(key)).sort((a,b) => a[1].localeCompare(b[1], 'es'));
  protected source = 'ADMIN'; protected action = ''; protected outcome = '';
  ngOnInit(): void { void this.load(); }
  search(event: Event): void { event.preventDefault(); this.offset.set(0); void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { const page = await this.api.get<{ items: AuditRow[]; total: number }>('/audit', { source: this.source, action: this.action.trim().toUpperCase(),
        outcome: this.outcome, limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total); }
    catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
