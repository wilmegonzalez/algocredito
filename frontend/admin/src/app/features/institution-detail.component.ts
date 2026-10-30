import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDate, formatDateTime } from '../shared/format';
import { StatusBadgeComponent } from '../shared/ui';

interface Link { id: string; legalName: string; taxId: string; representativeRole: string; status: string; version: number; representationValidUntil: string | null;
  documents: Array<{ id: string; kind?: string; reference?: string }> | null; requestedByName: string; requestedAt: string; reviewedAt: string | null;
  reviewReason: string | null; endedAt: string | null; endReason: string | null; termsVersion: string }
interface View { tenantId: string; notice: string; subscriber: { name: string; legalName: string | null; taxId: string | null; entityType: string | null };
  financialOperator: { legalName: string; taxId: string | null; source: string; version: number } | null; items: Link[] }

@Component({
  selector: 'adm-institution-detail',
  imports: [StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (view(); as v) {
      <header class="page-header"><div><h1>{{ v.subscriber.name }}</h1><p>{{ v.notice }}</p></div></header>
      <section class="grid grid-2">
        <div class="card"><h2>Titular de la suscripción</h2><dl class="kv"><dt>Razón social</dt><dd>{{ v.subscriber.legalName ?? '—' }}</dd>
          <dt>Identificación</dt><dd>{{ v.subscriber.taxId ?? '—' }}</dd><dt>Tipo</dt><dd>{{ v.subscriber.entityType ?? '—' }}</dd></dl></div>
        <div class="card"><h2>Operadora jurídica fijada</h2>
          @if (v.financialOperator; as op) { <dl class="kv"><dt>Entidad</dt><dd>{{ op.legalName }} {{ op.taxId ? '· ' + op.taxId : '' }}</dd><dt>Origen</dt><dd>{{ op.source }} · v{{ op.version }}</dd></dl>
            <p class="notice notice-warning">Una operadora con historia no se sustituye. Los acreedores históricos no cambian.</p> }
          @else { <p class="muted">Aún no fijada.</p> }</div>
      </section>
      <p class="notice notice-warning" role="status">La aprobación de representaciones está bloqueada hasta disponer de consulta segura de los documentos privados.</p>
      @for (l of v.items; track l.id) {
        <section class="card"><h2>{{ l.legalName }} · RNC {{ l.taxId }} <adm-status [status]="l.status" /></h2>
          <dl class="kv"><dt>Representante</dt><dd>{{ l.requestedByName }} · {{ l.representativeRole }}</dd><dt>Solicitada</dt><dd>{{ fmt(l.requestedAt) }}</dd>
            <dt>Vigencia de representación</dt><dd>{{ l.representationValidUntil ? date(l.representationValidUntil) : 'Sin vencimiento declarado' }}</dd>
            <dt>Alcance</dt><dd>Términos {{ l.termsVersion }}</dd>
            <dt>Revisión</dt><dd>{{ l.reviewedAt ? fmt(l.reviewedAt) + ' — ' + l.reviewReason : '—' }}</dd>
            @if (l.endedAt) { <dt>Fin</dt><dd>{{ fmt(l.endedAt) }} — {{ l.endReason }}</dd> }
            <dt>Evidencia</dt><dd class="row">@for (d of l.documents ?? []; track d.id) {
              <span class="muted">{{ d.kind ?? 'Documento' }} · consulta no disponible</span> } @empty { — }</dd></dl>
          @if (canDecide) {
            <div class="row" style="margin-top:12px">
              @if (l.status === 'PENDING_REVIEW') {

                <button type="button" class="btn btn-danger" (click)="decide(v.tenantId, l, 'REJECT')">Rechazar</button>
              }
              @if (l.status === 'APPROVED') { <button type="button" class="btn btn-danger" (click)="decide(v.tenantId, l, 'REVOKE')">Revocar</button> }
            </div>
          }
        </section>
      } @empty { <p class="muted card">La empresa no tiene vinculaciones.</p> }
    } @else if (!error()) { <p class="muted">Cargando…</p> }`
})
export class InstitutionDetailComponent implements OnInit {
  readonly tenantId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  protected readonly canDecide = inject(SessionStore).can('institutions.decide');
  protected readonly view = signal<View | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  protected readonly date = formatDate;
  ngOnInit(): void { void this.load(); }
  async load(): Promise<void> {
    try { this.view.set(await this.api.get<View>(`/institutions/${this.tenantId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  async decide(tenantId: string, link: Link, decision: 'REJECT' | 'REVOKE'): Promise<void> {
    const titles = { APPROVE: 'Aprobar representación', REJECT: 'Rechazar representación', REVOKE: 'Revocar representación' };
    const reason = await this.dialogs.askReason({ title: titles[decision], confirmLabel: titles[decision], danger: true,
      message: 'Revisa la evidencia íntegra. Aprobar no habilita Ahorro ni amplía facultades de aprobaciones anteriores; revocar conserva identidad y obligaciones.' });
    if (!reason) return;
    try { await this.api.post(`/institutions/${tenantId}/links/${link.id}/decision`, { decision, expectedVersion: link.version, reason });
      this.dialogs.notify('success', 'Decisión registrada.'); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
