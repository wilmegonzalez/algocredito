import { FriendlyPipe, label } from '../shared/labels';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../core/api.service';
import { DialogService } from '../core/dialog.service';
import { SessionStore } from '../core/session.store';
import { formatDateTime } from '../shared/format';
import { StatusBadgeComponent } from '../shared/ui';

const ROLES = ['SUPERADMIN', 'SECURITY_ADMIN', 'SUPPORT_OPERATOR', 'COMMERCIAL_ADMIN', 'AUDITOR'];
interface AdminRow { id: string; email: string; displayName: string; status: string; roles: string[]; lastLoginAt: string | null; locked: boolean; activeSessions: number }
interface SessionRow { id: string; adminId: string; displayName: string; stage: string; lastSeenAt: string; ip: string | null; userAgent: string | null }

@Component({
  selector: 'adm-security',
  imports: [FriendlyPipe, FormsModule, StatusBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="page-header"><div><h1>Seguridad</h1><p>Administradores de la plataforma, roles y sesiones del panel. Nadie modifica sus propios roles.</p></div></header>
    @if (error()) { <p class="notice notice-danger" role="alert">{{ error() }}</p> }
    @if (activation(); as a) {
      <div class="notice notice-warning" role="status">Enlace de activación (se muestra una sola vez; entrégalo por un canal seguro):<br>
        <span class="mono">{{ origin }}{{ a }}</span> <button type="button" class="btn btn-sm" (click)="activation.set(null)">Ocultar</button></div>
    }
    <section class="card"><h2>Administradores</h2><div class="table-wrap"><table><thead><tr><th>Persona</th><th>Roles</th><th>Estado</th><th>Último ingreso</th><th class="actions">Acciones</th></tr></thead><tbody>
      @for (a of admins(); track a.id) {
        <tr><td>{{ a.displayName }}<br><small class="muted">{{ a.email }}</small></td><td>{{ roleNames(a.roles) }}</td>
          <td><adm-status [status]="a.status" />{{ a.locked ? ' · bloqueado' : '' }}</td><td>{{ fmt(a.lastLoginAt) }}</td>
          <td class="actions">@if (manage && a.id !== me) {
            <div class="admin-actions"><select [attr.aria-label]="'Rol para ' + a.displayName" #role><option value="" disabled selected>Rol…</option>@for (r of roles; track r) { <option [value]="r">{{ r | friendly }}</option> }</select>
            <button type="button" class="btn btn-sm" (click)="changeRole(a, role.value, 'grant')">Conceder</button>
            <button type="button" class="btn btn-sm" (click)="changeRole(a, role.value, 'revoke')">Retirar</button>
            <button type="button" class="btn btn-sm" (click)="toggle(a)">{{ a.status === 'DISABLED' ? 'Habilitar' : 'Desactivar' }}</button></div> }</td></tr>
      }
    </tbody></table></div>
    @if (manage) {
      <form class="filters" style="margin-top:16px" (submit)="create($event)">
        <label class="field">Correo <input type="email" name="email" [(ngModel)]="email" required></label>
        <label class="field">Nombre <input name="name" [(ngModel)]="name" required minlength="2"></label>
        <label class="field">Rol inicial <select name="newRole" [(ngModel)]="newRole">@for (r of roles; track r) { <option [value]="r">{{ r | friendly }}</option> }</select></label>
        <button type="submit" class="btn btn-primary" [disabled]="!email || name.length < 2">Crear administrador</button>
      </form>
    }</section>
    <section class="card"><h2>Sesiones activas del panel</h2><div class="table-wrap"><table><thead><tr><th>Persona</th><th>Etapa</th><th>Última actividad</th><th>Origen</th><th></th></tr></thead><tbody>
      @for (s of sessions(); track s.id) { <tr><td>{{ s.displayName }}</td><td>{{ s.stage | friendly }}</td><td>{{ fmt(s.lastSeenAt) }}</td><td>{{ s.ip ?? '—' }}</td>
        <td class="actions"><button type="button" class="btn btn-sm" (click)="revoke(s)">Revocar</button></td></tr> }
    </tbody></table></div></section>`
})
export class SecurityComponent implements OnInit {
  protected roleNames(values: string[]): string { return values.map(label).join(' · '); }
  private readonly api = inject(ApiService);
  private readonly dialogs = inject(DialogService);
  private readonly session = inject(SessionStore);
  protected readonly manage = this.session.can('security.admins.manage');
  protected readonly me = this.session.admin()?.id;
  protected readonly roles = ROLES;
  protected readonly origin = location.origin;
  protected readonly admins = signal<AdminRow[]>([]);
  protected readonly sessions = signal<SessionRow[]>([]);
  protected readonly error = signal<string | null>(null);
  protected readonly activation = signal<string | null>(null);
  protected readonly fmt = formatDateTime;
  protected email = ''; protected name = ''; protected newRole = 'AUDITOR';
  ngOnInit(): void { void this.load(); }
  async load(): Promise<void> {
    try { const [admins, sessions] = await Promise.all([this.api.get<AdminRow[]>('/security/admins'), this.api.get<SessionRow[]>('/security/sessions')]);
      this.admins.set(admins); this.sessions.set(sessions); }
    catch (error) { this.error.set((error as Error).message); }
  }
  async create(event: Event): Promise<void> {
    event.preventDefault();
    const reason = await this.dialogs.askReason({ title: 'Crear administrador', message: 'Se generará un enlace de activación de un solo uso.', confirmLabel: 'Crear' });
    if (!reason) return;
    try { const created = await this.api.post<{ activationPath: string }>('/security/admins', { email: this.email.trim(), displayName: this.name.trim(), roles: [this.newRole], reason });
      this.activation.set(created.activationPath); this.email = ''; this.name = ''; await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async changeRole(admin: AdminRow, role: string, action: 'grant' | 'revoke'): Promise<void> {
    if (!role) { this.dialogs.notify('error', 'Elige un rol.'); return; }
    const reason = await this.dialogs.askReason({ title: `${action === 'grant' ? 'Conceder' : 'Retirar'} ${label(role)} a ${admin.displayName}`, confirmLabel: 'Confirmar', danger: action === 'revoke' });
    if (!reason) return;
    try { await this.api.post(`/security/admins/${admin.id}/roles/${action}`, { role, reason }); this.dialogs.notify('success', 'Rol actualizado.'); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async toggle(admin: AdminRow): Promise<void> {
    const status = admin.status === 'DISABLED' ? 'ACTIVE' : 'DISABLED';
    const reason = await this.dialogs.askReason({ title: `${status === 'DISABLED' ? 'Desactivar' : 'Habilitar'} a ${admin.displayName}`, confirmLabel: 'Confirmar', danger: status === 'DISABLED' });
    if (!reason) return;
    try { await this.api.post(`/security/admins/${admin.id}/status`, { status, reason }); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
  async revoke(row: SessionRow): Promise<void> {
    const reason = await this.dialogs.askReason({ title: `Revocar sesión de ${row.displayName}`, confirmLabel: 'Revocar', danger: true });
    if (!reason) return;
    try { await this.api.post(`/security/sessions/${row.id}/revoke`, { reason }); await this.load(); }
    catch (error) { this.dialogs.notify('error', (error as Error).message); }
  }
}
