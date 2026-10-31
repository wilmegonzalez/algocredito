import { FriendlyPipe, label } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { formatDateTime } from '../shared/format';
import { StatusBadgeComponent, RecordFieldsComponent } from '../shared/ui';

interface RequestDetail {
  id: string; type: string; status: string; tenantId: string | null; tenantName: string | null; targetUserId: string | null; targetEmail: string | null;
  targetName: string | null; payload: Record<string, unknown>; reason: string; requestedByName: string; requestedAt: string;
  identityVerification: { method: string; reference: string; verifiedAt: string } | null; reviewerName: string | null; reviewedAt: string | null;
  reviewNote: string | null; executedByName: string | null; executedAt: string | null; executionResult: Record<string, unknown> | null;
  lastError: string | null; version: number;
  events: Array<{ version: number; fromStatus: string | null; toStatus: string; note: string | null; createdAt: string; actorName: string }>;
  capabilities: { canReview: boolean; canVerifyIdentity: boolean; canProvideInfo: boolean; canCancel: boolean; canExecute: boolean };
}

@Component({
  selector: 'adm-request-detail',
  imports: [FriendlyPipe, FormsModule, RouterLink, StatusBadgeComponent, RecordFieldsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (item(); as r) {
      <header class="page-header"><div><h1>{{ label(r.type) }}</h1><p><adm-status [status]="r.status" /> · versión {{ r.version }}</p></div>
        <a class="btn" routerLink="/solicitudes">Volver</a></header>
      <section class="grid grid-2 request-layout">
        <div class="card"><h2>Solicitud</h2><dl class="kv">
          @if (r.targetUserId) { <dt>Usuario</dt><dd><a [routerLink]="['/usuarios', r.targetUserId]">{{ r.targetName }} · {{ r.targetEmail }}</a></dd> }
          @if (r.tenantId) { <dt>Empresa</dt><dd><a [routerLink]="['/empresas', r.tenantId]">{{ r.tenantName }}</a></dd> }
          <dt class="record-title">Parámetros</dt><dd class="record-value"><adm-record-fields [value]="r.payload" /></dd><dt>Motivo</dt><dd>{{ r.reason }}</dd>
          <dt>Solicitó</dt><dd>{{ r.requestedByName }} · {{ fmt(r.requestedAt) }}</dd>
          <dt>Revisó</dt><dd>{{ r.reviewerName ?? '—' }} {{ r.reviewedAt ? '· ' + fmt(r.reviewedAt) : '' }} {{ r.reviewNote ? '— ' + r.reviewNote : '' }}</dd>
          <dt>Ejecutó</dt><dd>{{ r.executedByName ?? '—' }} {{ r.executedAt ? '· ' + fmt(r.executedAt) : '' }}</dd>
          @if (r.type === 'USER_MFA_RESET') { <dt>Identidad</dt><dd>{{ r.identityVerification ? readable(r.identityVerification.method) + ' · ' + r.identityVerification.reference : 'Sin verificar (obligatoria antes de aprobar)' }}</dd> }
          @if (r.executionResult) { <dt class="record-title">Resultado</dt><dd class="record-value"><adm-record-fields [value]="r.executionResult" /></dd> }
          @if (r.lastError) { <dt>Último error</dt><dd class="notice notice-danger">{{ r.lastError | friendly }}</dd> }
        </dl></div>
        <div class="card"><h2>Acciones</h2>
          <div class="stack">
            @if (r.capabilities.canVerifyIdentity && !r.identityVerification) {
              <form class="stack" (submit)="verify($event, r)">
                <label class="field">Método de verificación <select name="method" [(ngModel)]="method" required>
                  <option value="VIDEO_CALL_WITH_ID">Videollamada con documento</option><option value="IN_PERSON_ID">Presencial con documento</option>
                  <option value="CALLBACK_REGISTERED_PHONE">Devolución de llamada al teléfono registrado</option>
                  <option value="TENANT_OWNER_CONFIRMATION">Confirmación del propietario de la empresa</option></select></label>
                <label class="field">Referencia <input name="reference" [(ngModel)]="reference" minlength="3" required placeholder="Ticket, acta o grabación"></label>
                <button type="submit" class="btn" [disabled]="reference.trim().length < 3">Registrar verificación de identidad</button>
              </form>
            }
            @if (r.capabilities.canReview) {
              <div class="row">
                @if (r.status === 'PENDING') { <button type="button" class="btn" (click)="act(r, 'START_REVIEW')">Tomar en revisión</button> }
                <button type="button" class="btn" (click)="act(r, 'REQUEST_INFO', 'Pedir información')">Pedir información</button>
                <button type="button" class="btn btn-primary" (click)="act(r, 'APPROVE', 'Aprobar')">Aprobar</button>
                <button type="button" class="btn btn-danger" (click)="act(r, 'REJECT', 'Rechazar')">Rechazar</button>
              </div>
            }
            @if (r.capabilities.canProvideInfo) { <button type="button" class="btn" (click)="act(r, 'PROVIDE_INFO', 'Aportar información')">Aportar información</button> }
            @if (r.capabilities.canExecute) { <button type="button" class="btn btn-primary" (click)="execute(r)" [disabled]="busy()">Ejecutar</button> }
            @if (r.capabilities.canCancel) { <button type="button" class="btn" (click)="act(r, 'CANCEL', 'Cancelar solicitud')">Cancelar solicitud</button> }
            @if (!anyAction(r)) { <p class="muted">No tienes acciones disponibles: quien solicita no aprueba ni ejecuta, y cada etapa exige su rol.</p> }
          </div></div>
      </section>
      <section class="card"><h2>Historial</h2><div class="table-wrap"><table><thead><tr><th>Versión</th><th>Cambio</th><th>Persona</th><th>Nota</th><th>Fecha</th></tr></thead><tbody>
        @for (e of r.events; track e.version) { <tr><td>{{ e.version }}</td><td>{{ status(e.fromStatus) }} → {{ status(e.toStatus) }}</td><td>{{ e.actorName }}</td><td>{{ e.note ?? '' }}</td><td>{{ fmt(e.createdAt) }}</td></tr> }
      </tbody></table></div></section>
    } @else if (!error()) { <p class="muted">Cargando…</p> }`,
  styles: [` .request-layout{grid-template-columns:minmax(0,1.4fr) minmax(280px,.8fr);align-items:start} .kv .record-title,.kv .record-value{grid-column:1 / -1}.kv .record-title{color:var(--text);font-weight:600;margin-top:8px} @media(max-width:1100px){.request-layout{grid-template-columns:minmax(0,1fr)}} `]
})
export class RequestDetailComponent implements OnInit {
  readonly requestId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  protected readonly item = signal<RequestDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly busy = signal(false);
  protected readonly fmt = formatDateTime;
  protected method = 'VIDEO_CALL_WITH_ID'; protected reference = '';
  ngOnInit(): void { void this.load(); }
  label(type: string): string { return label(type); }
  status(value: string | null): string { return value ? label(value) : 'Nueva'; }
  protected readonly readable = label;
  anyAction(r: RequestDetail): boolean { return Object.values(r.capabilities).some(Boolean); }
  async load(): Promise<void> {
    try { this.item.set(await this.api.get<RequestDetail>(`/requests/${this.requestId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  async act(r: RequestDetail, action: string, title?: string): Promise<void> {
    let note: string | undefined;
    if (action !== 'START_REVIEW') {
      const value = await this.dialogs.askReason({ title: title ?? action, confirmLabel: title ?? 'Confirmar', danger: action === 'REJECT' || action === 'CANCEL', minLength: 3 });
      if (!value) return;
      note = value;
    }
    await this.run(() => this.api.post(`/requests/${r.id}/transition`, { action, expectedVersion: r.version, note }));
  }
  async verify(event: Event, r: RequestDetail): Promise<void> {
    event.preventDefault();
    await this.run(() => this.api.post(`/requests/${r.id}/transition`, { action: 'VERIFY_IDENTITY', expectedVersion: r.version,
      identityVerification: { method: this.method, reference: this.reference.trim() } }));
  }
  async execute(r: RequestDetail): Promise<void> {
    await this.run(() => this.api.post(`/requests/${r.id}/execute`, { expectedVersion: r.version }), 'Solicitud ejecutada.');
  }
  private async run(work: () => Promise<unknown>, success = 'Solicitud actualizada.'): Promise<void> {
    this.busy.set(true);
    try { await work(); this.dialogs.notify('success', success); } catch (error) { this.dialogs.notify('error', (error as Error).message); }
    finally { this.busy.set(false); await this.load(); }
  }
}
