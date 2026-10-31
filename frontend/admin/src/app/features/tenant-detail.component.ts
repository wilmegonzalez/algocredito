import { FriendlyPipe } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDate, formatDateTime, idempotencyKey } from '../shared/format';
import { StatusBadgeComponent } from '../shared/ui';

interface TenantDetail {
  tenantId: string; name: string; legalName: string | null; rnc: string | null; status: string; createdAt: string; suspendedAt: string | null; suspensionReason: string | null;
  access: { platformSuspension: { at: string; reason: string } | null; accessBlocked: boolean; commercialStatus: string; billingAuthority: string | null; financialRestriction: string };
  subscriber: { legalName: string | null; taxId: string | null; taxIdType: string | null; entityType: string | null } | null;
  financialOperator: { current: { legalName: string; taxId: string | null; source: string; version: number; createdAt: string } | null };
  subscription: { status: string; billingAuthority: string; plan: { name: string; code: string; maxUsers: number | null; maxActiveLoans: number | null; maxClients: number | null; maxBranches: number | null } | null } | null;
  trial: { active: boolean; endsAt: string; daysRemaining: number } | null;
  trialHistory: Array<{ id: string; startsAt: string; endsAt: string; grantType: string; reason: string | null; closedAt: string | null }>;
  members: Array<{ userId: string; name: string; email: string; role: string; isActive: boolean; mfaEnabled: boolean; mfaLocked: boolean }>;
  platformHistory: Array<{ action: string; outcome: string; reason: string | null; createdAt: string }>;
  sharedTaxId: Array<{ id: string; name: string; createdAt: string }>;
}

@Component({
  selector: 'adm-tenant-detail',
  imports: [FriendlyPipe, RouterLink, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (tenant(); as t) {
      <header class="page-header"><div><h1>{{ t.name }}</h1><p>{{ t.legalName }} {{ t.rnc ? '· RNC ' + t.rnc : '' }} · <adm-status [status]="t.status" /></p></div>
        <div class="row">
          @if (session.hasRole('COMMERCIAL_ADMIN', 'SECURITY_ADMIN')) {
            @if (t.suspendedAt) { <button type="button" class="btn" (click)="request('TENANT_REACTIVATE')">Solicitar reactivación</button> }
            @else { <button type="button" class="btn btn-danger" (click)="request('TENANT_SUSPEND')">Solicitar suspensión</button> }
          }
          @if (session.can('subscriptions.view')) { <a class="btn" [routerLink]="['/suscripciones']" [queryParams]="{ tenant: t.tenantId }">Ver suscripción</a> }
          @if (session.can('institutions.view')) { <a class="btn" [routerLink]="['/instituciones', t.tenantId]">Institución operadora</a> }
        </div></header>
      <section class="grid grid-2">
        <div class="card"><h2>Acceso</h2><dl class="kv">
          <dt>Suspensión de plataforma</dt><dd>{{ t.access.platformSuspension ? 'Sí, ' + fmt(t.access.platformSuspension.at) + ' — ' + t.access.platformSuspension.reason : 'No' }}</dd>
          <dt>Acceso bloqueado</dt><dd>{{ t.access.accessBlocked ? 'Sí' : 'No' }}</dd>
          <dt>Estado comercial</dt><dd>{{ t.access.commercialStatus | friendly }} ({{ t.access.billingAuthority | friendly }})</dd>
          <dt>Restricción financiera</dt><dd>No la gestiona el panel</dd></dl></div>
        <div class="card"><h2>Titular de la suscripción</h2><dl class="kv">
          <dt>Razón social</dt><dd>{{ t.subscriber?.legalName ?? '—' }}</dd><dt>Identificación</dt><dd>{{ t.subscriber?.taxId ? ((t.subscriber.taxIdType ?? '') + ' ' + t.subscriber.taxId) : 'Sin identificación registrada' }}</dd>
          <dt>Tipo</dt><dd>{{ t.subscriber?.entityType | friendly }}</dd></dl>
          <h2 style="margin-top:16px">Institución operadora</h2>
          @if (t.financialOperator.current; as op) { <dl class="kv"><dt>Entidad</dt><dd>{{ op.legalName }} {{ op.taxId ? '· ' + op.taxId : '' }}</dd>
            <dt>Origen</dt><dd>{{ op.source | friendly }} · versión {{ op.version }}</dd><dt>Fijada</dt><dd>{{ fmt(op.createdAt) }}</dd></dl> }
          @else { <p class="muted">Aún no fijada.</p> }</div>
        <div class="card"><h2>Plan y límites (proyección confirmada)</h2>
          @if (t.subscription?.plan; as plan) { <dl class="kv"><dt>Plan</dt><dd>{{ plan.name }}</dd><dt>Usuarios</dt><dd>{{ plan.maxUsers ?? 'Ilimitado' }}</dd>
            <dt>Préstamos activos</dt><dd>{{ plan.maxActiveLoans ?? 'Ilimitado' }}</dd><dt>Clientes</dt><dd>{{ plan.maxClients ?? 'Ilimitado' }}</dd><dt>Sucursales</dt><dd>{{ plan.maxBranches ?? 'Ilimitado' }}</dd></dl> }
          @else { <p class="muted">Sin plan confirmado.</p> }
          <p class="notice">AlgoBack es la autoridad de planes pagados, precios y cobros.</p></div>
        <div class="card"><h2>Prueba</h2>
          <p>@if (t.trial?.active && t.trial; as trial) { Activa, vence {{ fmt(trial.endsAt) }} ({{ trial.daysRemaining }} días) } @else { Sin prueba activa }</p>
          @if (t.sharedTaxId.length) { <p class="notice notice-warning">Otras {{ t.sharedTaxId.length }} empresa(s) comparten la identificación fiscal: revisa posibles abusos.</p> }
          <a class="btn btn-sm" routerLink="/trials">Gestionar pruebas</a></div>
      </section>
      <section class="card"><h2>Usuarios ({{ t.members.length }})</h2><div class="table-wrap"><table>
        <thead><tr><th>Nombre</th><th>Rol</th><th>Estado</th><th>MFA</th></tr></thead><tbody>
        @for (m of t.members; track m.userId) { <tr><td><a [routerLink]="['/usuarios', m.userId]">{{ m.name }}</a><br><small class="muted">{{ m.email }}</small></td>
          <td>{{ m.role | friendly }}</td><td>{{ m.isActive && m.userActive ? 'Activo' : 'Inactivo' }}</td><td>{{ m.mfaEnabled ? 'Activo' : 'No' }}{{ m.mfaLocked ? ' · bloqueado' : '' }}</td></tr> }
        </tbody></table></div></section>
      <section class="card"><h2>Historial de prueba y plataforma</h2>
        <div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Evento</th><th>Detalle</th></tr></thead><tbody>
          @for (p of t.trialHistory; track p.id) { <tr><td>{{ date(p.startsAt) }}</td><td>{{ p.grantType | friendly }}</td><td>hasta {{ date(p.endsAt) }} {{ p.reason ?? '' }}</td></tr> }
          @for (h of t.platformHistory; track $index) { <tr><td>{{ fmt(h.createdAt) }}</td><td>{{ h.action | friendly }}</td><td>{{ h.outcome | friendly }} {{ h.reason ?? '' }}</td></tr> }
        </tbody></table></div></section>
    } @else if (!error()) { <p class="muted">Cargando…</p> }`
})
export class TenantDetailComponent implements OnInit {
  readonly tenantId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  protected readonly session = inject(SessionStore);
  protected readonly tenant = signal<TenantDetail & { members: Array<TenantDetail['members'][number] & { userActive?: boolean }> } | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  protected readonly date = formatDate;
  async ngOnInit(): Promise<void> {
    try { this.tenant.set(await this.api.get(`/tenants/${this.tenantId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  async request(type: 'TENANT_SUSPEND' | 'TENANT_REACTIVATE'): Promise<void> {
    const reason = await this.dialogs.askReason({ title: type === 'TENANT_SUSPEND' ? 'Solicitar suspensión de la empresa' : 'Solicitar reactivación',
      message: 'Bloquea o restablece el acceso. Otra persona debe aprobar y ejecutar. No modifica saldos, préstamos ni obligaciones.',
      confirmLabel: 'Crear solicitud', danger: type === 'TENANT_SUSPEND' });
    if (!reason) return;
    try {
      const created = await this.api.post<{ id: string }>('/requests', { type, tenantId: this.tenantId(), payload: {}, reason, idempotencyKey: idempotencyKey('tenant') });
      this.dialogs.notify('success', 'Solicitud creada.');
      await this.router.navigate(['/solicitudes', created.id]);
    } catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
