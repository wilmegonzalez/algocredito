import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { formatDateTime } from '../shared/format';
import { PagerComponent } from '../shared/ui';

interface PendingLink { tenantId: string; tenantName: string; linkId: string; legalName: string; taxId: string; requestedAt: string }

@Component({
  selector: 'adm-institutions',
  imports: [RouterLink, PagerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Instituciones representadas</h1>
      <p>Revisión independiente de la representación de la operadora jurídica única. Aprobar no habilita Ahorro ni equivale a una licencia gubernamental.</p></div></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Empresa</th><th>Institución</th><th>RNC</th><th>Solicitada</th></tr></thead><tbody>
      @for (l of rows(); track l.linkId) { <tr><td><a [routerLink]="['/instituciones', l.tenantId]">{{ l.tenantName }}</a></td><td>{{ l.legalName }}</td><td>{{ l.taxId }}</td><td>{{ fmt(l.requestedAt) }}</td></tr> }
      @empty { <tr><td colspan="4" class="muted">{{ loading() ? 'Cargando…' : 'No hay vinculaciones en revisión.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class InstitutionsComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly rows = signal<PendingLink[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 25;
  protected readonly fmt = formatDateTime;
  ngOnInit(): void { void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { const page = await this.api.get<{ items: PendingLink[]; total: number }>('/institutions/pending', { limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total); }
    catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
