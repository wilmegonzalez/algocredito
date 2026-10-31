import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDate, formatDateTime, idempotencyKey } from '../shared/format';

export const SAVINGS_STATES: Record<string, string> = {
  PENDING_REVIEW: 'Solicitud pendiente de revisión', RENEWAL_REVIEW: 'Nueva declaración pendiente de revisión', GRANTED: 'Elegible',
  LEGACY_TRANSITION: 'Transición: habilitación anterior sin revisar', SUSPENDED: 'Suspendida', REVOKED: 'Revocada', EXPIRED: 'Vencida',
  BASIS_INACTIVE: 'Base jurídica no vigente', NOT_REQUESTED: 'Sin solicitud', NOT_REQUIRED: 'No requerida'
};

interface Summary {
  state: string; legalBasisValid: boolean; eligible: boolean; authorized: boolean; platformProhibited: boolean;
  declaration: { id: string; version: number; action: string; createdAt: string } | null; signedAuthorizationId: string | null;
  lastDecision: { sequence: number; action: string; createdAt: string; validUntil: string | null } | null;
  accountsByStatus: Record<string, number>; accountsWithBalance: number; movements: number; pendingOperations: number;
  activeHolds: number; activeMandates: number; interestAccruedNotCredited: number; interestPostings: number;
}
interface Detail {
  tenantId: string; subscriber: { name: string; legalName: string | null; taxId: string | null }; summary: Summary; notice: string;
  declarations: Array<{ id: string; version: number; action: string; institutionKind: string; legalName: string; taxId: string; legalReference: string;
    authority: string; fiscalMode: string; validFrom: string; validUntil: string | null; documents: Array<{ kind: string; reference: string; sha256: string }>;
    actorName: string; reason: string; createdAt: string }>;
  decisions: Array<{ sequence: number; action: string; validUntil: string | null; reason: string; createdAt: string }>;
}

@Component({
  selector: 'adm-savings-detail',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p><a routerLink="/ahorro">← Elegibilidad de ahorro</a></p>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (detail(); as d) {
      <header class="page-header"><div><h1>{{ d.subscriber.name }}</h1><p>{{ states[d.summary.state] ?? d.summary.state }}</p></div></header>
      <p class="notice">{{ d.notice }}</p>
      <section class="card"><h2>Decisión de la plataforma</h2>
        <p>Base jurídica: {{ d.summary.legalBasisValid ? 'vigente' : 'no vigente' }}{{ d.summary.platformProhibited ? ' · prohibición firmada vigente' : '' }}.
          Operación admitida: {{ d.summary.authorized ? 'sí' : 'no' }}.</p>
        @if (session.can('requests.view')) { <div class="actions">
          @if (canGrant(d.summary)) { <button type="button" class="btn btn-primary" (click)="request('SAVINGS_ELIGIBILITY_GRANT', d)">Solicitar concesión</button> }
          @if (d.summary.lastDecision && ['GRANTED','LEGACY_TRANSITION'].includes(d.summary.lastDecision.action)) {
            <button type="button" class="btn" (click)="request('SAVINGS_ELIGIBILITY_SUSPEND', d)">Solicitar suspensión</button> }
          @if (d.summary.lastDecision && d.summary.lastDecision.action !== 'REVOKED') {
            <button type="button" class="btn btn-danger" (click)="request('SAVINGS_ELIGIBILITY_REVOKE', d)">Solicitar revocación</button> }
        </div> }
      </section>
      <section class="card"><h2>Obligaciones existentes (solo conteos)</h2>
        <p>Cuentas: @for (s of statusEntries(d.summary); track s[0]) { {{ s[0] }} {{ s[1] }} · } con saldo {{ d.summary.accountsWithBalance }} ·
          movimientos {{ d.summary.movements }} · operaciones pendientes {{ d.summary.pendingOperations }} · retenciones activas {{ d.summary.activeHolds }} ·
          débitos automáticos {{ d.summary.activeMandates }} · intereses devengados sin acreditar {{ d.summary.interestAccruedNotCredited }}.</p>
        <p class="muted">Suspender o revocar impide nuevas aperturas y depósitos; las devoluciones, saldos e historia se conservan.</p>
      </section>
      <section class="card"><h2>Declaraciones de la empresa</h2><div class="table-wrap"><table>
        <thead><tr><th>Versión</th><th>Acción</th><th>Institución</th><th>Respaldo</th><th>Vigencia</th></tr></thead><tbody>
        @for (x of d.declarations; track x.id) { <tr><td>{{ x.version }}<br><small class="muted">{{ fmt(x.createdAt) }} · {{ x.actorName }}</small></td><td>{{ x.action }}</td>
          <td>{{ x.legalName }} · RNC {{ x.taxId }}<br><small>{{ x.authority }} · {{ x.legalReference }}</small></td>
          <td>@for (doc of x.documents; track doc.sha256) { <small>{{ doc.kind }} · {{ doc.reference }} · {{ doc.sha256.slice(0, 12) }}</small><br> }</td>
          <td>{{ date(x.validFrom) }} – {{ x.validUntil ? date(x.validUntil) : 'sin fecha' }}</td></tr> }
        </tbody></table></div></section>
      <section class="card"><h2>Historial de decisiones</h2><div class="table-wrap"><table><thead><tr><th>#</th><th>Decisión</th><th>Motivo</th><th>Fecha</th></tr></thead><tbody>
        @for (x of d.decisions; track x.sequence) { <tr><td>{{ x.sequence }}</td><td>{{ x.action }}{{ x.validUntil ? ' hasta ' + date(x.validUntil) : '' }}</td><td>{{ x.reason }}</td><td>{{ fmt(x.createdAt) }}</td></tr> }
        @empty { <tr><td colspan="4" class="muted">Sin decisiones.</td></tr> }
      </tbody></table></div></section>
    } @else if (!error()) { <p class="muted">Cargando…</p> }`
})
export class SavingsDetailComponent implements OnInit {
  readonly tenantId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  protected readonly session = inject(SessionStore);
  protected readonly detail = signal<Detail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly states = SAVINGS_STATES;
  protected readonly fmt = formatDateTime;
  protected readonly date = formatDate;
  async ngOnInit(): Promise<void> {
    try { this.detail.set(await this.api.get<Detail>(`/savings/${this.tenantId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  protected canGrant(s: Summary): boolean {
    return s.legalBasisValid && !s.platformProhibited && !s.eligible && Boolean(s.declaration?.action === 'ENABLED' || s.signedAuthorizationId);
  }
  protected statusEntries(s: Summary): Array<[string, number]> { return Object.entries(s.accountsByStatus); }
  async request(type: 'SAVINGS_ELIGIBILITY_GRANT' | 'SAVINGS_ELIGIBILITY_SUSPEND' | 'SAVINGS_ELIGIBILITY_REVOKE', d: Detail): Promise<void> {
    const grant = type === 'SAVINGS_ELIGIBILITY_GRANT';
    const reason = await this.dialogs.askReason({ title: grant ? 'Solicitar concesión de elegibilidad' : type === 'SAVINGS_ELIGIBILITY_SUSPEND' ? 'Solicitar suspensión' : 'Solicitar revocación',
      message: grant ? 'Indica qué revisaste del expediente. Otra persona debe aprobar y una tercera puede ejecutar tras reautenticarse.'
        : 'Detiene nuevas aperturas y depósitos. No borra cuentas, saldos ni movimientos; las devoluciones autorizadas continúan.',
      confirmLabel: 'Crear solicitud', danger: !grant });
    if (!reason) return;
    const payload: Record<string, unknown> = { regulatoryClass: 'DEPOSIT_TAKING', expectedSequence: d.summary.lastDecision?.sequence ?? 0 };
    if (grant) {
      if (d.summary.declaration?.action === 'ENABLED') payload['declarationId'] = d.summary.declaration.id;
      else payload['signedAuthorizationId'] = d.summary.signedAuthorizationId;
    }
    try {
      const created = await this.api.post<{ id: string }>('/requests', { type, tenantId: this.tenantId(), payload, reason, idempotencyKey: idempotencyKey('savings') });
      this.dialogs.notify('success', 'Solicitud creada.');
      await this.router.navigate(['/solicitudes', created.id]);
    } catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
