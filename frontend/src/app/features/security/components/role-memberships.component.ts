import {
  ChangeDetectorRef, Component, DestroyRef, ElementRef, EventEmitter, Injector,
  Input, OnInit, Output, afterNextRender, inject
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { firstValueFrom, forkJoin, of, finalize, Subject, debounceTime, map, type Subscription } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LucidePlus as Plus, LucideSearch as Search, LucideX as X } from '@lucide/angular';
import { SessionService } from '../../../core/session.service';
import { ConfirmationService } from '../../../core/confirmation.service';
import { ToastService } from '../../../core/toast.service';
import { SecurityApiService, type RolePeoplePage, type RolePeopleGroup } from '../data-access/security-api.service';
import { PaginationBarComponent } from '../../../shared/ui/pagination-bar.component';
import { apiErrorMessage } from '../../../shared/utils/ui-error';
import { IconComponent } from '../../../shared/ui/icon.component';
import { RowActionsMenuComponent, type RowAction } from '../../../shared/ui/row-actions-menu.component';
import { StatusBadgeComponent } from '../../../shared/ui/status-badge.component';
import { AccessibleTablesDirective } from '../../../shared/ui/accessible-tables.directive';
import type { PermissionGroup, RoleDefinition, TeamMember } from '../models/security.models';

export interface MembershipSnapshot { members: TeamMember[]; roles: RoleDefinition[]; }
type CandidateFilter = Exclude<RolePeopleGroup, 'MEMBERS'>;

/** Presenta la relación canónica desde cualquiera de sus extremos, sin decidir autorizaciones. */
@Component({
  selector: 'app-role-memberships', standalone: true,
  imports: [FormsModule, RouterLink, IconComponent, RowActionsMenuComponent, StatusBadgeComponent, AccessibleTablesDirective, PaginationBarComponent],
  templateUrl: './role-memberships.component.html', styleUrl: './role-memberships.component.scss'
})
export class RoleMembershipsComponent implements OnInit {
  @Input() role: RoleDefinition | null = null;
  @Input() member: TeamMember | null = null;
  @Input() permissionCatalog: PermissionGroup[] = [];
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
  result = '';
  failures: {name: string; message: string}[] = [];
  search = '';
  memberStatus = 'ALL';
  selected = '';
  readonly selectedCandidates = new Map<string, TeamMember>();
  readonly selectedRemovals = new Map<string, TeamMember>();
  loaded = false;
  picking = false;
  candidateSearch = '';
  candidateFilter: CandidateFilter = 'AVAILABLE';
  pagination: RolePeoplePage | null = null;
  private pageRequest?: Subscription;
  private readonly searchChanged = new Subject<number>();
  private searchRevision = 0;

  get sessionId() { return this.session.session()?.membershipId; }
  get canReadMembers() { return this.session.hasPermission('team.view') || this.session.hasPermission('team.manage'); }
  get canManage() { return this.session.hasPermission('team.manage'); }
  get currentMember() { return this.loaded ? this.members.find(m => m.id === this.member?.id) : this.member; }
  get selectedCandidateNames() {
    return [...this.selectedCandidates.values()].map(member => member.name);
  }
  get canAssignToRole() {
    return !!this.role && !this.role.isOwner && !this.assignmentBlockReason;
  }
  get assignmentBlockReason(): string {
    if (!this.role || this.role.isOwner) return '';
    if (!this.canManage) return 'Para agregar usuarios a este rol necesitas el permiso Administrar usuarios.';
    if (!this.canManagePermissions(this.role.permissions)) return 'Tu rol permite consultar estos usuarios. Para asignar este rol se requiere autoridad sobre sus permisos.';
    return '';
  }
  get needsDesignationGuidance(): boolean {
    return !!this.role?.permissions.some(permission =>
      permission.startsWith('compliance.officer.')
      || permission.startsWith('compliance.investigations.')
      || permission.startsWith('compliance.reports.')
      || permission.startsWith('compliance.program.')
    );
  }
  get canViewDesignation(): boolean {
    return this.session.hasPermission('compliance.view');
  }
  private canManagePermissions(permissions: readonly string[]): boolean {
    return this.session.session()?.roleCode === 'OWNER'
      || permissions.every(permission => this.session.hasRolePermission(permission));
  }
  roleDescription(id: string) {
    const r = this.catalog.find(role => role.id === id);
    return r ? `${r.description || 'Rol de seguridad'} · ${r.isOwner ? 'Acceso total' : r.permissions.length + (r.permissions.length === 1 ? ' permiso' : ' permisos')}` : 'Rol de seguridad';
  }
  rolesOf(member: TeamMember) {
    return member.roles?.length ? member.roles : [{roleId: member.roleId, roleName: member.roleName, roleCode: member.roleCode, isPrimary: true}];
  }
  permissionsFromOtherRoles(member: TeamMember): string[] {
    if (!this.role || this.role.permissions.includes('*')) return [];
    const direct = new Set(this.role.permissions);
    return (member.effectivePermissions ?? member.permissions).filter(permission => !direct.has(permission));
  }
  permissionFromOtherRoles(member: TeamMember, key: string): string {
    const label = key === '*' ? 'Acceso del propietario'
      : this.permissionCatalog.flatMap(group => group.permissions).find(permission => permission.key === key)?.label
        ?? key;
    const sources = this.rolesOf(member).filter(assignment => {
      if (assignment.roleId === this.role?.id) return false;
      const permissions = this.catalog.find(role => role.id === assignment.roleId)?.permissions
        ?? (assignment.isPrimary ? member.permissions : []);
      return permissions.includes(key);
    }).map(assignment => assignment.isPrimary ? `${assignment.roleName} (principal)` : assignment.roleName);
    return sources.length ? `${label} por ${sources.join(', ')}` : label;
  }
  canChange(member: TeamMember, role?: RoleDefinition) {
    return this.canManage && member.id !== this.sessionId && member.roleCode !== 'OWNER'
      && this.canManagePermissions(member.effectivePermissions ?? member.permissions)
      && (!role || (!role.isOwner && this.canManagePermissions(role.permissions)));
  }
  get assignedMembers() { return this.loading ? [] : this.members; }
  get totalPages() {
    return this.pagination ? Math.max(1, Math.ceil(this.pagination.total / this.pagination.pageSize)) : 1;
  }
  get assignedRoles() { const m = this.currentMember; return m ? this.rolesOf(m) : []; }
  get availableRoles() {
    const m = this.currentMember;
    return this.catalog.filter(r => m && this.canChange(m, r) && !this.rolesOf(m).some(a => a.roleId === r.id));
  }
  isPrimary(member: TeamMember) { return this.rolesOf(member).some(r => r.roleId === this.role?.id && r.isPrimary); }
  canRemoveFromRole(member: TeamMember) {
    return !!this.role && this.canChange(member, this.role) && !this.isPrimary(member);
  }
  selectMember(selection: Map<string, TeamMember>, member: TeamMember, checked: boolean) {
    if (this.busy || this.loading) return;
    if (checked) selection.set(member.id, member);
    else selection.delete(member.id);
  }
  candidateState(member: TeamMember): CandidateFilter {
    if (this.role && this.rolesOf(member).some(r => r.roleId === this.role!.id)) return 'ASSIGNED';
    return this.role && member.isActive && this.canChange(member, this.role) ? 'AVAILABLE' : 'UNAVAILABLE';
  }
  get candidates() { return this.loading ? [] : this.members; }
  candidateCount(filter: CandidateFilter) { return this.pagination?.counts[filter] ?? 0; }
  candidateReason(member: TeamMember) {
    if (this.candidateState(member) === 'ASSIGNED') return this.isPrimary(member) ? 'Rol principal' : 'Ya tiene este rol';
    if (!member.isActive) return 'Cuenta inactiva';
    if (member.id === this.sessionId) return 'No puedes cambiar tu propio acceso';
    if (member.roleCode === 'OWNER') return 'Propietario protegido';
    return 'Requiere permisos superiores';
  }
  memberActions(member: TeamMember): RowAction[] {
    return [{id: 'remove', label: 'Quitar del rol', danger: true,
      disabled: this.busy || this.loading || !this.canRemoveFromRole(member),
      disabledReason: this.isPrimary(member) ? 'Es su rol principal. Sustitúyelo desde Editar usuario.'
        : !this.canManage ? 'No tienes permiso para administrar usuarios.'
        : member.id === this.sessionId ? 'No puedes cambiar tu propio acceso.'
        : 'No puedes administrar permisos superiores a los tuyos.'}];
  }
  memberAction(action: string, member: TeamMember) {
    if (action === 'remove' && this.role) void this.remove(member, this.role);
  }
  ngOnInit() {
    this.searchChanged.pipe(debounceTime(300), takeUntilDestroyed(this.destroy))
      .subscribe(revision => { if (revision === this.searchRevision && !this.busy) void this.loadPage(1); });
    void this.load();
  }
  updateSearch(value: string) {
    if (this.picking) this.candidateSearch = value;
    else this.search = value;
    this.pageRequest?.unsubscribe();
    this.loading = true;
    this.searchChanged.next(++this.searchRevision);
  }
  changeCandidateFilter(filter: CandidateFilter) {
    this.candidateFilter = filter;
    void this.loadPage(1);
  }
  changeMemberStatus(status: string) {
    this.memberStatus = status;
    void this.loadPage(1);
  }
  clearMemberFilters() {
    this.search = '';
    this.changeMemberStatus('ALL');
  }
  private focus(selector: string) {
    afterNextRender(() => { if (!this.destroy.destroyed) this.host.nativeElement.querySelector<HTMLElement>(selector)?.focus(); }, {injector: this.injector});
  }
  openPicker() {
    if (this.loading || this.busy || !this.loaded || !this.canAssignToRole) return;
    this.picking = true; this.candidateSearch = ''; this.candidateFilter = 'AVAILABLE';
    this.selectedRemovals.clear();
    this.failures = [];
    this.result = '';
    void this.loadPage(1);
    this.focus('[data-candidate-search]');
  }
  async confirmDiscardSelection(): Promise<boolean> {
    if (this.busy) return false;
    if ((this.selected || this.selectedCandidates.size) && !await this.confirmation.ask({title: 'Descartar selección',
      message: 'Tienes una selección pendiente. ¿Quieres descartarla?',
      confirmLabel: 'Descartar selección', tone: 'danger'})) return false;
    this.selected = ''; this.selectedCandidates.clear(); this.picking = false;
    return true;
  }
  async closePicker() {
    if (await this.confirmDiscardSelection()) {
      void this.loadPage(1);
      this.focus('[data-open-picker]');
      this.cdr.markForCheck();
    }
  }
  load(notify = false) {
    if (!this.canReadMembers) { this.error = 'Necesitas permiso para consultar usuarios de la empresa.'; return; }
    const catalog = this.canManage || this.session.hasPermission('roles.view') ? this.api.roles() : of({roles: [] as RoleDefinition[]});
    return this.loadPage(1, catalog.pipe(map(response => response.roles)), notify);
  }
  loadPage(page: number, catalog = of(this.catalog), notify = false) {
    ++this.searchRevision;
    this.pageRequest?.unsubscribe();
    this.loading = true;
    this.error = '';
    const listing = this.role
      ? this.api.rolePeople(this.role.id, this.picking ? this.candidateFilter : 'MEMBERS',
        this.picking ? 'ALL' : this.memberStatus, this.picking ? this.candidateSearch : this.search, page)
      : this.api.memberById(this.member!.id).pipe(map(items => ({ items, page, pageSize: 25, total: items.length,
        counts: { ASSIGNED: 0, AVAILABLE: 0, UNAVAILABLE: 0 } })));
    return new Promise<void>(resolve => {
      this.pageRequest = forkJoin({ listing, catalog }).pipe(
        takeUntilDestroyed(this.destroy),
        finalize(() => { this.loading = false; this.cdr.markForCheck(); resolve(); })
      ).subscribe({
        next: response => {
          this.pagination = response.listing;
          this.members = response.listing.items;
          this.catalog = response.catalog;
          this.loaded = true;
          if (notify) this.changed.emit({ members: this.members, roles: this.catalog });
        },
        error: error => {
          this.loaded = false;
          this.error = apiErrorMessage(error, 'No pudimos actualizar las membresías. Reintenta para consultar su estado actual.');
        }
      });
    });
  }
  async add() {
    if (this.role) {
      const members = [...this.selectedCandidates.values()].filter(member => this.candidateState(member) === 'AVAILABLE');
      await this.mutate(members, this.role, false);
      return;
    }
    const member = this.currentMember;
    const role = this.catalog.find(r => r.id === this.selected);
    if (member && role) await this.mutate([member], role, false);
  }
  async removeSelected() {
    if (!this.role) return;
    for (const [id, member] of this.selectedRemovals) {
      if (!this.canRemoveFromRole(member)) this.selectedRemovals.delete(id);
    }
    await this.mutate([...this.selectedRemovals.values()], this.role, true);
  }
  async remove(member: TeamMember, role: RoleDefinition) { await this.mutate([member], role, true); }
  removeAssigned(roleId: string) {
    const member = this.currentMember, role = this.catalog.find(r => r.id === roleId);
    if (member && role) void this.remove(member, role);
  }
  private async mutate(members: TeamMember[], role: RoleDefinition, remove: boolean) {
    if (this.busy || this.loading || !this.loaded || !members.length) return;
    if (members.some(member => !this.canChange(member, role)
      || (remove && this.rolesOf(member).some(assigned => assigned.roleId === role.id && assigned.isPrimary)))) return;
    this.busy = true; this.pending.emit(true);
    const single = members.length === 1;
    const action = remove ? 'Retirar' : 'Agregar';
    try {
      const label = single ? `${action} rol` : `${action} ${members.length} usuarios`;
      const target = single ? members[0].name : `${members.length} usuarios seleccionados`;
      if (!await this.confirmation.ask({title: label,
        message: `${remove ? 'Retirar' : 'Asignar'} «${role.name}» ${remove ? 'de' : 'a'} ${target}.`,
        detail: 'Se conservarán los demás roles. El cambio se aplica por usuario y cierra sus sesiones en esta empresa.',
        confirmLabel: label, tone: remove ? 'danger' : 'primary'}) || this.destroy.destroyed) return;
      this.error = '';
      this.result = '';
      this.failures = [];
      const updates = new Map<string, TeamMember>();
      const failures: typeof this.failures = [];
      for (const member of members) {
        try {
          const updated = await firstValueFrom(this.api.changeMemberRole(member.id, role.id, remove).pipe(
            takeUntilDestroyed(this.destroy)), {defaultValue: null});
          if (this.destroy.destroyed) return;
          if (updated) {
            updates.set(updated.id, updated);
            this.selectedCandidates.delete(member.id);
            this.selectedRemovals.delete(member.id);
          }
        } catch (error) {
          failures.push({name: member.name, message: apiErrorMessage(error, 'No pudimos confirmar el cambio.')});
        }
      }
      if (this.destroy.destroyed) return;
      if (single && failures.length) this.error = failures[0].message;
      else this.failures = failures;
      if (updates.size) {
        this.members = this.members.map(member => updates.get(member.id) ?? member);
        this.selected = '';
        if (!failures.length) this.picking = false;
        this.changed.emit({members: [...updates.values()], roles: []});
        if (single) this.toast.success(remove ? 'Rol retirado.' : 'Rol agregado.');
        else this.result = `${updates.size} de ${members.length} cambios aplicados.`;
        await this.load(true);
        this.focus(failures.length ? '[data-membership-failures]' : '[data-members-heading]');
      } else if (!single && failures.length) {
        this.focus('[data-membership-failures]');
      }
    } finally { this.busy = false; this.pending.emit(false); this.cdr.markForCheck(); }
  }
}
