import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { formatDateTime } from '../shared/format';
import { PagerComponent } from '../shared/ui';
import { SAVINGS_STATES } from './savings-detail.component';

interface QueueRow { tenantId: string; tenantName: string; state: string; declarationVersion: number | null; declaredAt: string | null; lastAction: string | null; decidedAt: string | null }

/** Elegibilidad de ahorro (180): la empresa solicita; solo la plataforma decide. */
@Component({
  selector: 'adm-savings',
  imports: [RouterLink, PagerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Elegibilidad de ahorro</h1>
      <p>Las empresas solicitan operar ahorro con su declaración y documentos. La elegibilidad la concede, suspende o revoca únicamente la plataforma,
        con solicitud, aprobación de otra persona y reautenticación. No equivale a una licencia gubernamental.</p></div></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Empresa</th><th>Estado</th><th>Declaración</th><th>Última decisión</th></tr></thead><tbody>
      @for (r of rows(); track r.tenantId) { <tr><td><a [routerLink]="['/ahorro', r.tenantId]">{{ r.tenantName }}</a></td><td>{{ states[r.state] ?? r.state }}</td>
        <td>{{ r.declarationVersion ? 'Versión ' + r.declarationVersion + ' · ' + fmt(r.declaredAt) : 'Documento firmado' }}</td>
        <td>{{ r.lastAction ? (actions[r.lastAction] ?? r.lastAction) + ' · ' + fmt(r.decidedAt) : 'Sin decisión' }}</td></tr> }
      @empty { <tr><td colspan="4" class="muted">{{ loading() ? 'Cargando…' : 'No hay empresas con solicitudes o decisiones de ahorro.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />`
})
export class SavingsComponent implements OnInit {
  private readonly api = inject(ApiService);
  protected readonly rows = signal<QueueRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly limit = 25;
  protected readonly fmt = formatDateTime;
  protected readonly states = SAVINGS_STATES;
  protected readonly actions: Record<string, string> = { GRANTED: 'Concedida', SUSPENDED: 'Suspendida', REVOKED: 'Revocada', LEGACY_TRANSITION: 'Transición' };
  ngOnInit(): void { void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { const page = await this.api.get<{ items: QueueRow[]; total: number }>('/savings', { limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total); }
    catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
}
