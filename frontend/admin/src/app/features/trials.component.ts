import { FriendlyPipe } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDateTime, idempotencyKey } from '../shared/format';
import { PagerComponent } from '../shared/ui';
import type { TenantRow } from './tenants.component';

/**
 * Pruebas: la autoridad es la prueba local de AlgoCrédito (subscriptions +
 * subscription_trial_periods). Extender o conceder una prueba pasa por una
 * solicitud aprobada por otra persona. Nunca convierte una prueba en un plan pagado.
 */
@Component({
  selector: 'adm-trials',
  imports: [FriendlyPipe, FormsModule, RouterLink, PagerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Períodos de prueba</h1><p>Pruebas locales de AlgoCrédito. Los planes pagados, precios y cobros pertenecen exclusivamente a AlgoBack.</p></div></header>
    <form class="filters filters--two" (submit)="search($event)">
      <label class="field">Prueba <select name="trial" [(ngModel)]="trial"><option value="ACTIVE">Activas</option><option value="EXPIRED">Vencidas</option><option value="">Todas</option></select></label>
      <label class="field">Buscar <input name="search" [(ngModel)]="query"></label>
      <button type="submit" class="btn btn-primary">Filtrar</button>
    </form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    <div class="table-wrap"><table><thead><tr><th>Empresa</th><th>Prueba</th><th>Suscripción</th><th class="actions">Acciones</th></tr></thead><tbody>
      @for (t of rows(); track t.tenantId) {
        <tr><td><a [routerLink]="['/empresas', t.tenantId]">{{ t.name }}</a></td>
          <td>{{ t.trial ? (t.trial.active ? 'Activa · ' + t.trial.daysRemaining + ' días · vence ' + fmt(t.trial.endsAt) : 'Vencida ' + fmt(t.trial.endsAt)) : 'Sin prueba' }}</td>
          <td>{{ (t.subscription?.status ?? 'NONE') | friendly }} · {{ t.subscription?.billingAuthority | friendly }}</td>
          <td class="actions">@if (canRequest) {
            <button type="button" class="btn btn-sm" (click)="extend(t, extendDialog)" [disabled]="!t.trial?.active">Extender</button>
            <button type="button" class="btn btn-sm" (click)="grant(t)" [disabled]="!!t.trial?.active">Nueva prueba 14 días</button> }</td></tr>
      } @empty { <tr><td colspan="4" class="muted">{{ loading() ? 'Cargando…' : 'Sin resultados.' }}</td></tr> }
    </tbody></table></div>
    <adm-pager [total]="total()" [offset]="offset()" [limit]="limit" (page)="go($event)" />
    <dialog class="modal" #extendDialog aria-labelledby="extend-title">
      <form (submit)="confirmExtend($event, extendDialog)">
        <h2 id="extend-title">Solicitar extensión de prueba</h2>
        <p class="muted">{{ target()?.name }}. Máximo de días según la configuración del servicio.</p>
        <label class="field">Días <input type="number" name="days" min="1" max="90" [(ngModel)]="days" required></label>
        <label class="field">Motivo <textarea name="reason" [(ngModel)]="reason" minlength="10" required></textarea></label>
        <div class="dialog-actions"><button type="button" class="btn" (click)="extendDialog.close()">Cancelar</button>
          <button type="submit" class="btn btn-primary" [disabled]="reason.trim().length < 10 || days < 1">Crear solicitud</button></div>
      </form>
    </dialog>`
})
export class TrialsComponent implements OnInit {
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  protected readonly canRequest = inject(SessionStore).hasRole('COMMERCIAL_ADMIN', 'SUPPORT_OPERATOR');
  protected readonly rows = signal<TenantRow[]>([]);
  protected readonly total = signal(0);
  protected readonly offset = signal(0);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly target = signal<TenantRow | null>(null);
  protected readonly limit = 25;
  protected readonly fmt = formatDateTime;
  protected trial = 'ACTIVE'; protected query = ''; protected days = 7; protected reason = '';
  ngOnInit(): void { void this.load(); }
  search(event: Event): void { event.preventDefault(); this.offset.set(0); void this.load(); }
  go(offset: number): void { this.offset.set(offset); void this.load(); }
  async load(): Promise<void> {
    this.loading.set(true); this.error.set(null);
    try { const page = await this.api.get<{ items: TenantRow[]; total: number }>('/tenants', { trial: this.trial, search: this.query, limit: this.limit, offset: this.offset() });
      this.rows.set(page.items); this.total.set(page.total); }
    catch (error) { this.error.set((error as Error).message); } finally { this.loading.set(false); }
  }
  extend(tenant: TenantRow, dialog: HTMLDialogElement): void {
    this.target.set(tenant); this.days = 7; this.reason = '';
    dialog.showModal();
  }
  async confirmExtend(event: Event, dialog: HTMLDialogElement): Promise<void> {
    event.preventDefault();
    try { const created = await this.api.post<{ id: string }>('/requests', { type: 'TRIAL_EXTEND', tenantId: this.target()!.tenantId,
      payload: { days: Number(this.days) }, reason: this.reason.trim(), idempotencyKey: idempotencyKey('trial') });
      dialog.close(); await this.router.navigate(['/solicitudes', created.id]); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async grant(tenant: TenantRow): Promise<void> {
    const reason = await this.dialogs.askReason({ title: 'Solicitar nueva prueba de 14 días', message: `${tenant.name}. Se rechaza si tiene un plan pagado activo o superó el máximo de pruebas.`, confirmLabel: 'Crear solicitud' });
    if (!reason) return;
    try { const created = await this.api.post<{ id: string }>('/requests', { type: 'TRIAL_GRANT_14_DAYS', tenantId: tenant.tenantId, payload: {}, reason, idempotencyKey: idempotencyKey('grant') });
      await this.router.navigate(['/solicitudes', created.id]); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
