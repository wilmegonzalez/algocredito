import { FriendlyPipe, label, deliveryLabel } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDateTime, idempotencyKey } from '../shared/format';
import { StatusBadgeComponent } from '../shared/ui';

interface UserDetail {
  id: string; name: string; email: string; username: string; isActive: boolean; passwordChangedAt: string; createdAt: string;
  memberships: Array<{ tenantId: string; tenantName: string; role: string; isActive: boolean; mfaEnabled: boolean; mfaLockedUntil: string | null; mfaLastResetAt: string | null }>;
  sessions: Array<{ id: string; tenantId: string; issuedAt: string; lastSeenAt: string; revokedAt: string | null; revokedReason: string | null; deviceName: string | null; authMethod: string; ip: string | null }>;
  accessEvents: Array<{ action: string; createdAt: string; ip: string | null }>;
  passkeys: Array<{ id: string; name: string; createdAt: string; revokedAt: string | null }>;
  recoveries: Array<{ id: string; initiatedBy: string; createdAt: string; expiresAt: string; usedAt: string | null; invalidatedReason: string | null; deliveryStatus: string }>;
  requests: Array<{ id: string; type: string; status: string; requestedAt: string }>;
  lock: Array<{ tenantId: string; cause: string; until: string }>;
  inactiveCause: string | null;
}

@Component({
  selector: 'adm-user-detail',
  imports: [FriendlyPipe, RouterLink, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (user(); as u) {
      <header class="page-header"><div><h1>{{ u.name }}</h1><p>{{ u.email }} · {{ u.username }} · {{ u.isActive ? 'Activo' : 'Desactivado' }}</p></div>
        <div class="row">
          @if (session.can('users.recovery.initiate') && session.feature('passwordRecovery')) { <button type="button" class="btn" (click)="recover()">Enviar recuperación de contraseña</button> }
          @if (session.can('users.sessions.revoke')) { <button type="button" class="btn" (click)="revokeSessions()">Revocar sesiones</button> }
          @if (session.hasRole('SUPPORT_OPERATOR', 'SECURITY_ADMIN')) {
            <button type="button" class="btn" (click)="request('USER_ACCESS_UNLOCK')" [disabled]="!u.lock.length">Solicitar desbloqueo</button>
            <button type="button" class="btn btn-danger" (click)="request('USER_MFA_RESET')">Solicitar restablecimiento del autenticador</button>
          }
        </div></header>
      @if (session.can('users.recovery.initiate') && !session.feature('passwordRecovery')) {
        <p class="notice" role="status">La recuperación por correo no está disponible. No se generarán enlaces hasta contar con entrega de correo.</p>
      }
      @if (u.lock.length) { <p class="notice notice-warning">Bloqueo por intentos MFA fallidos en {{ u.lock.length }} empresa(s), hasta {{ fmt(u.lock[0].until) }}.</p> }
      @if (u.inactiveCause) { <p class="notice notice-warning">Causa de inactividad: {{ u.inactiveCause === 'USER_DISABLED' ? 'cuenta desactivada' : 'sin acceso activo a empresas' }}. No se resuelve con un desbloqueo.</p> }
      <section class="card"><h2>Accesos por empresa</h2><div class="table-wrap"><table><thead><tr><th>Empresa</th><th>Rol</th><th>Estado</th><th>MFA</th><th>Último restablecimiento</th></tr></thead><tbody>
        @for (m of u.memberships; track m.tenantId) { <tr><td><a [routerLink]="['/empresas', m.tenantId]">{{ m.tenantName }}</a></td><td>{{ m.role | friendly }}</td>
          <td>{{ m.isActive ? 'Activo' : 'Inactivo' }}</td><td>{{ m.mfaEnabled ? 'Activo' : 'No' }}</td><td>{{ fmt(m.mfaLastResetAt) }}</td></tr> }
      </tbody></table></div></section>
      <section class="grid grid-2" style="margin-top:16px">
        <div class="card"><h2>Sesiones recientes</h2><div class="table-wrap"><table><thead><tr><th>Inicio</th><th>Método</th><th>Estado</th></tr></thead><tbody>
          @for (s of u.sessions; track s.id) { <tr><td>{{ fmt(s.issuedAt) }}<br><small class="muted">{{ s.deviceName ?? '' }} {{ s.ip ?? '' }}</small></td><td>{{ s.authMethod | friendly }}</td>
            <td>{{ s.revokedAt ? 'Revocada · ' + readable(s.revokedReason) : 'Vigente' }}</td></tr> } @empty { <tr><td colspan="3" class="muted">Sin sesiones.</td></tr> }
        </tbody></table></div></div>
        <div class="card"><h2>Eventos de acceso</h2><ul>
          @for (e of u.accessEvents; track $index) { <li>{{ fmt(e.createdAt) }} · {{ e.action | friendly }} {{ e.ip ? '· ' + e.ip : '' }}</li> } @empty { <li class="muted">Sin eventos.</li> }
        </ul></div>
        <div class="card"><h2>Recuperaciones de contraseña</h2><ul>
          @for (r of u.recoveries; track r.id) { <li>{{ fmt(r.createdAt) }} · {{ r.initiatedBy === 'SELF' ? 'Autoservicio' : 'Soporte' }} · {{ delivery(r.deliveryStatus) }} ·
            {{ r.usedAt ? 'usada' : r.invalidatedReason ? 'invalidada' : 'vigente hasta ' + fmt(r.expiresAt) }}</li> } @empty { <li class="muted">Ninguna.</li> }
        </ul></div>
        <div class="card"><h2>Passkeys y solicitudes</h2><ul>
          @for (p of u.passkeys; track p.id) { <li>{{ p.name }} · {{ p.revokedAt ? 'revocada' : 'activa' }}</li> }
          @for (r of u.requests; track r.id) { <li><a [routerLink]="['/solicitudes', r.id]">{{ label(r.type) }}</a> · <adm-status [status]="r.status" /></li> }
        </ul></div>
      </section>
    } @else if (!error()) { <p class="muted">Cargando…</p> }`
})
export class UserDetailComponent implements OnInit {
  readonly userId = input.required<string>();
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  private readonly router = inject(Router);
  protected readonly session = inject(SessionStore);
  protected readonly user = signal<UserDetail | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  protected readonly readable = label;
  protected readonly delivery = deliveryLabel;
  ngOnInit(): void { void this.load(); }
  label(type: string): string { return label(type); }
  async load(): Promise<void> {
    try { this.user.set(await this.api.get<UserDetail>(`/users/${this.userId()}`)); } catch (error) { this.error.set((error as Error).message); }
  }
  async recover(): Promise<void> {
    const reason = await this.dialogs.askReason({ title: 'Enviar recuperación de contraseña',
      message: 'El enlace de un solo uso va al correo registrado del usuario. Nadie del panel lo ve ni fija la contraseña.', confirmLabel: 'Enviar' });
    if (!reason) return;
    try { const result = await this.api.post<{ delivery: string }>(`/users/${this.userId()}/password-recovery`, { reason });
      this.dialogs.notify('success', `Recuperación iniciada. ${deliveryLabel(result.delivery)}.`); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async revokeSessions(): Promise<void> {
    const reason = await this.dialogs.askReason({ title: 'Revocar todas las sesiones', message: 'Cierra las sesiones del usuario en todas sus empresas.', confirmLabel: 'Revocar', danger: true });
    if (!reason) return;
    try { const result = await this.api.post<{ sessionsRevoked: number }>(`/users/${this.userId()}/sessions/revoke`, { reason });
      this.dialogs.notify('success', `Sesiones revocadas: ${result.sessionsRevoked}.`); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async request(type: 'USER_MFA_RESET' | 'USER_ACCESS_UNLOCK'): Promise<void> {
    const reason = await this.dialogs.askReason({ title: type === 'USER_MFA_RESET' ? 'Solicitar restablecimiento del autenticador' : 'Solicitar desbloqueo',
      message: type === 'USER_MFA_RESET' ? 'Operación de alto riesgo: requiere verificación de identidad por otra persona, aprobación separada y ejecución con reautenticación. El correo por sí solo no basta.'
        : 'Solo levanta el bloqueo temporal por intentos fallidos.', confirmLabel: 'Crear solicitud', danger: type === 'USER_MFA_RESET' });
    if (!reason) return;
    try {
      const created = await this.api.post<{ id: string }>('/requests', { type, targetUserId: this.userId(), payload: {}, reason, idempotencyKey: idempotencyKey('user') });
      await this.router.navigate(['/solicitudes', created.id]);
    } catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
