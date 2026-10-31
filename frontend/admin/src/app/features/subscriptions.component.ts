import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { RecordFieldsComponent } from '../shared/ui';

interface SubscriptionView { tenantId: string; authority: string; notice: string;
  subscription: Record<string, unknown> | null; entitlement: Record<string, unknown> | null }

/** Solo consulta de la proyección confirmada; sin segundo motor de facturación. */
@Component({
  selector: 'adm-subscriptions',
  imports: [FormsModule, RecordFieldsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Suscripciones y planes</h1><p>Consulta. AlgoBack es la autoridad: altas pagadas, precios, cobros, facturas y cambios de plan se gestionan allí.</p></div></header>
    <form class="filters filters--one" (submit)="search($event)"><label class="field">Referencia de empresa <input name="tenant" [(ngModel)]="tenantId" required placeholder="Pega la referencia de la empresa"></label>
      <button type="submit" class="btn btn-primary">Consultar</button></form>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (view(); as v) {
      <p class="notice">{{ v.notice }}</p>
      <section class="grid grid-2" style="margin-top:16px">
        <div class="card"><h2>Suscripción local</h2>@if (v.subscription) { <adm-record-fields [value]="v.subscription" /> } @else { <p class="muted">Sin suscripción.</p> }</div>
        <div class="card"><h2>Derechos confirmados por AlgoBack</h2>@if (v.entitlement) { <adm-record-fields [value]="v.entitlement" /> } @else { <p class="muted">Sin proyección confirmada.</p> }</div>
      </section>
    }`
})
export class SubscriptionsComponent implements OnInit {
  readonly tenant = input<string | undefined>();
  private readonly api = inject(ApiService);
  protected readonly view = signal<SubscriptionView | null>(null);
  protected readonly error = signal<string | null>(null);
  protected tenantId = '';
  ngOnInit(): void { if (this.tenant()) { this.tenantId = this.tenant()!; void this.load(); } }
  search(event: Event): void { event.preventDefault(); void this.load(); }
  async load(): Promise<void> {
    this.error.set(null);
    try { this.view.set(await this.api.get<SubscriptionView>(`/tenants/${encodeURIComponent(this.tenantId.trim())}/subscription`)); }
    catch (error) { this.error.set((error as Error).message); this.view.set(null); }
  }
}
