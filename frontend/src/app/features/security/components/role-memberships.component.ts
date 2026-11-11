import {
  ChangeDetectorRef, Component, DestroyRef, ElementRef, EventEmitter, Injector,
  Input, OnInit, Output, afterNextRender, inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { forkJoin, of, finalize } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LucidePlus as Plus, LucideSearch as Search, LucideX as X } from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { SecurityApiService } from '../data-access/security-api.service';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { IconComponent } from '../../../shared/ui/icon.component';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import type { RoleDefinition, TeamMember } from '../models/security.models';

export interface MembershipSnapshot { members: TeamMember[]; roles: RoleDefinition[]; }
type CandidateFilter = 'AVAILABLE' | 'ASSIGNED' | 'UNAVAILABLE';

/** Presenta la relación canónica desde cualquiera de sus extremos, sin decidir autorizaciones. */
@Component({
  selector: 'app-role-memberships', standalone: true,
  imports: [FormsModule, IconComponent, RowActionsMenuComponent, StatusBadgeComponent],
  templateUrl: './role-memberships.component.html', styleUrl: './role-memberships.component.scss'
})
export class RoleMembershipsComponent implements OnInit {
  @Input() role: RoleDefinition | null = null;
  @Input() member: TeamMember | null = null;
  @Output() changed = new EventEmitter<MembershipSnapshot>();
  @Output() pending = new EventEmitter<boolean>();
  private readonly api = inject(SecurityApiService);
  private readonly session = inject(SessionService);
  private readonly confirmation = inject(ConfirmationService);
  private readonly toast = inject(ToastService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  readonly icons = { Plus, Search, X };
  readonly candidateFilters: {value: CandidateFilter; label: string}[] = [
    {value: 'AVAILABLE', label: 'Disponibles'}, {value: 'ASSIGNED', label: 'Asignados'},
    {value: 'UNAVAILABLE', label: 'No elegibles'}
  ];
  members: TeamMember[] = [];
  catalog: RoleDefinition[] = [];
  loading = false;
  busy = false;
  error = '';
  search = '';
  selected = '';
  loaded = false;
  picking = false;
  candidateSearch = '';
  candidateFilter: CandidateFilter = 'AVAILABLE';

  get sessionId() { return this.session.session()?.membershipId; }
  get canReadMembers() { return this.session.hasPermission('team.view') || this.session.hasPermission('team.manage'); }
  get canManage() { return this.session.hasPermission('team.manage'); }
  get currentMember() { return this.members.find(m => m.id === this.member?.id) ?? this.member; }
  get selectedMember() { return this.members.find(m => m.id === this.selected); }
  roleDescription(id: string) {
    const r = this.catalog.find(role => role.id === id);
    return r ? `${r.description || 'Rol de seguridad'} · ${r.isOwner ? 'Acceso total' : r.permissions.length + (r.permissions.length === 1 ? ' permiso' : ' permisos')}` : 'Rol de seguridad';
  }
  rolesOf(member: TeamMember) {
    return member.roles?.length ? member.roles : [{roleId: member.roleId, roleName: member.roleName, roleCode: member.roleCode, isPrimary: true}];
  }
  canChange(member: TeamMember, role?: RoleDefinition) {
    return this.canManage && member.id !== this.sessionId && member.roleCode !== 'OWNER'
      && (member.effectivePermissions ?? member.permissions).every(p => this.session.hasRolePermission(p))
      && (!role || (!role.isOwner && role.permissions.every(p => this.session.hasRolePermission(p))));
  }
  private matches(member: TeamMember, text: string) {
    return [member.name, member.email, member.username, member.primaryBranchName,
      ...(member.branches ?? []).map(b => b.branchName)].join(' ').toLocaleLowerCase().includes(text.trim().toLocaleLowerCase());
  }
  get roleMembers() { return this.members.filter(m => this.role && this.rolesOf(m).some(r => r.roleId === this.role!.id)); }
  get assignedMembers() { return this.roleMembers.filter(m => this.matches(m, this.search)); }
  get assignedRoles() { const m = this.currentMember; return m ? this.rolesOf(m) : []; }
  get availableMembers() { return this.members.filter(m => this.candidateState(m) === 'AVAILABLE'); }
  get availableRoles() {
    const m = this.currentMember;
    return this.catalog.filter(r => m && this.canChange(m, r) && !this.rolesOf(m).some(a => a.roleId === r.id));
  }
  isPrimary(member: TeamMember) { return this.rolesOf(member).some(r => r.roleId === this.role?.id && r.isPrimary); }
  candidateState(member: TeamMember): CandidateFilter {
    if (this.role && this.rolesOf(member).some(r => r.roleId === this.role!.id)) return 'ASSIGNED';
    return this.role && member.isActive && this.canChange(member, this.role) ? 'AVAILABLE' : 'UNAVAILABLE';
  }
  get candidates() { return this.members.filter(m => this.candidateState(m) === this.candidateFilter && this.matches(m, this.candidateSearch)); }
  candidateCount(filter: CandidateFilter) { return this.members.filter(m => this.candidateState(m) === filter).length; }
  candidateReason(member: TeamMember) {
    if (this.candidateState(member) === 'ASSIGNED') return this.isPrimary(member) ? 'Rol principal' : 'Ya tiene este rol';
    if (!member.isActive) return 'Cuenta inactiva';
    if (member.id === this.sessionId) return 'No puedes cambiar tu propio acceso';
    if (member.roleCode === 'OWNER') return 'Propietario protegido';
    return 'Requiere permisos superiores';
  }
  memberActions(member: TeamMember): RowAction[] {
    return [{id: 'remove', label: 'Retirar miembro', danger: true,
      disabled: this.busy || this.loading || this.isPrimary(member) || !this.canChange(member, this.role ?? undefined),
      disabledReason: this.isPrimary(member) ? 'Es su rol principal. Sustitúyelo desde Editar usuario.'
        : !this.canManage ? 'No tienes permiso para administrar usuarios.'
        : member.id === this.sessionId ? 'No puedes cambiar tu propio acceso.'
        : 'No puedes administrar permisos superiores a los tuyos.'}];
  }
  memberAction(action: string, member: TeamMember) {
    if (action === 'remove' && this.role) void this.remove(member, this.role);
  }
  ngOnInit() { this.load(); }
  private focus(selector: string) {
    afterNextRender(() => { if (!this.destroy.destroyed) this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(); }, {injector: this.injector});
  }
  openPicker() {
    if (this.loading || this.busy || !this.loaded || !this.canManage || !this.role || this.role.isOwner) return;
    this.picking = true; this.candidateSearch = ''; this.candidateFilter = 'AVAILABLE';
    this.focus('[data-candidate-search]');
  }
  async confirmDiscardSelection(): Promise<boolean> {
    if (this.busy) return false;
    if (this.selected && !await this.confirmation.ask({title: 'Descartar selección',
      message: 'Tienes una selección sin asignar. ¿Quieres descartarla?',
      confirmLabel: 'Descartar selección', tone: 'danger'})) return false;
    this.selected = ''; this.picking = false;
    return true;
  }
  async closePicker() {
    if (await this.confirmDiscardSelection()) { this.focus('[data-open-picker]'); this.cdr.markForCheck(); }
  }
  load(notify = false) {
    if (!this.canReadMembers) { this.error = 'Necesitas permiso para consultar usuarios de la empresa.'; return; }
    this.loading = true; this.error = '';
    const catalog = this.canManage || this.session.hasPermission('roles.view') ? this.api.roles() : of({roles: [] as RoleDefinition[]});
    forkJoin({members: this.api.users(), catalog}).pipe(takeUntilDestroyed(this.destroy),
      finalize(() => { this.loading = false; this.cdr.markForCheck(); })).subscribe({
      next: r => { this.members = r.members; this.catalog = r.catalog.roles; this.loaded = true;
        if (notify) this.changed.emit({members: this.members, roles: this.catalog}); },
      error: e => { this.loaded = false; this.error = apiErrorMessage(e, 'No pudimos actualizar las membresías. Reintenta para consultar su estado actual.'); }
    });
  }
  async add() {
    const member = this.role ? this.members.find(m => m.id === this.selected) : this.currentMember;
    const role = this.role ?? this.catalog.find(r => r.id === this.selected);
    if (member && role) await this.mutate(member, role, false);
  }
  async remove(member: TeamMember, role: RoleDefinition) { await this.mutate(member, role, true); }
  removeAssigned(roleId: string) {
    const member = this.currentMember, role = this.catalog.find(r => r.id === roleId);
    if (member && role) void this.remove(member, role);
  }
  private async mutate(member: TeamMember, role: RoleDefinition, remove: boolean) {
    if (this.busy || !this.loaded || !this.canChange(member, role)) return;
    if (remove && this.rolesOf(member).some(r => r.roleId === role.id && r.isPrimary)) return;
    this.busy = true; this.pending.emit(true);
    try {
      if (!await this.confirmation.ask({title: remove ? 'Retirar rol' : 'Agregar rol',
        message: `${remove ? 'Retirar' : 'Asignar'} «${role.name}» ${remove ? 'de' : 'a'} ${member.name}.`,
        detail: 'Se conservarán los demás roles. Sus sesiones de esta empresa se cerrarán para aplicar el cambio de acceso.',
        confirmLabel: remove ? 'Retirar rol' : 'Agregar rol', tone: remove ? 'danger' : 'primary'})) return;
      this.error = '';
      await new Promise<void>(resolve => this.api.changeMemberRole(member.id, role.id, remove).pipe(
        takeUntilDestroyed(this.destroy), finalize(resolve)).subscribe({
        next: updated => {
          this.members = this.members.map(m => m.id === updated.id ? updated : m); this.selected = ''; this.picking = false;
          this.changed.emit({members: this.members, roles: []}); this.toast.success(remove ? 'Rol retirado.' : 'Rol agregado.');
          this.load(true); this.focus('[data-members-heading]');
        },
        error: e => { this.error = apiErrorMessage(e, 'No pudimos cambiar el rol. Conservamos tu selección para reintentar.'); }
      }));
    } finally { this.busy = false; this.pending.emit(false); this.cdr.markForCheck(); }
  }
}
