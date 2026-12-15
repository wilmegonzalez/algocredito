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
import { SecurityApiService, type RoleAssignmentChange, type RolePeoplePage, type RolePeopleGroup } from '../data-access/security-api.service';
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
  destination = '';
  transferFrom = '';
  replacement: string[] = [];
  editingSet = false;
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
    return this.session.session()?.isTenantOwner === true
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
    }).map(assignment => assignment.roleName);
    return sources.length ? `${label} por ${sources.join(', ')}` : label;
  }
  canChange(member: TeamMember, role?: RoleDefinition) {
    return this.canManage && member.id !== this.sessionId && !member.isTenantOwner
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
  canRemoveFromRole(member: TeamMember) {
    return !!this.role && this.canChange(member, this.role) && this.rolesOf(member).length > 1;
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
    if (this.candidateState(member) === 'ASSIGNED') return 'Ya tiene este rol';
    if (!member.isActive) return 'Cuenta inactiva';
    if (member.id === this.sessionId) return 'No puedes cambiar tu propio acceso';
    if (member.isTenantOwner) return 'Propietario protegido';
    return 'Requiere permisos superiores';
  }
  memberActions(member: TeamMember): RowAction[] {
    return [{id: 'remove', label: 'Quitar del rol', danger: true,
      disabled: this.busy || this.loading || !this.canRemoveFromRole(member),
      disabledReason: this.rolesOf(member).length === 1 ? 'Reemplaza o traslada el último rol antes de retirarlo.'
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
    const selected = [...this.selectedRemovals.values()];
    if (selected.some(member => !this.canRemoveFromRole(member))) {
      this.error = 'El lote incluye usuarios que conservarían cero roles o están protegidos. Usa un reemplazo o traslado.';
      return;
    }
    await this.mutate(selected, this.role, true);
  }
  async remove(member: TeamMember, role: RoleDefinition) { await this.mutate([member], role, true); }
  removeAssigned(roleId: string) {
    const member = this.currentMember, role = this.catalog.find(r => r.id === roleId);
    if (member && role) void this.remove(member, role);
  }
  get destinationRoles() {
    return this.catalog.filter(role => !role.isOwner && role.id !== this.role?.id && this.canManagePermissions(role.permissions));
  }

  async transfer() {
    if (!this.destination) return;
    const selected = this.role ? [...this.selectedRemovals.values()] : this.currentMember ? [this.currentMember] : [];
    const from = this.role?.id ?? this.transferFrom;
    if (!from || from === this.destination) return;
    await this.confirmChanges(selected.map(member=>({
      membershipId:member.id,operation:'TRANSFER',fromRoleId:from,toRoleId:this.destination
    })), 'Trasladar usuarios');
  }

  editRoleSet() {
    this.replacement = this.currentMember ? this.rolesOf(this.currentMember).map(role=>role.roleId) : [];
    this.editingSet = true;
  }

  async replaceRoles() {
    if (!this.replacement.length) return;
    const selected = this.role ? [...this.selectedRemovals.values()] : this.currentMember ? [this.currentMember] : [];
    await this.confirmChanges(selected.map(member => ({membershipId:member.id,operation:'REPLACE',roleIds:this.replacement})),
      'Reemplazar roles');
  }

  private async mutate(members: TeamMember[], role: RoleDefinition, remove: boolean) {
    if (members.some(member=>!this.canChange(member,role))) return;
    if (remove && members.some(member => this.rolesOf(member).length <= 1)) {
      this.error = 'Reemplaza o traslada el último rol antes de retirarlo.';
      return;
    }
    const label = remove ? 'Retirar rol' : 'Agregar rol';
    await this.confirmChanges(members.map(member=>({
      membershipId: member.id, operation:remove ? 'REMOVE' : 'ADD', roleIds:[role.id]
    })), label);
  }

  private async confirmChanges(changes: RoleAssignmentChange[], title: string) {
    if (this.busy || this.loading || !this.loaded || !changes.length) return;
    this.busy = true;
    this.pending.emit(true);
    this.error = '';
    this.result = '';
    this.failures = [];
    try {
      const preview = await firstValueFrom(this.api.changeRoleAssignments(changes));
      const labels = new Map(this.permissionCatalog.flatMap(group=>group.permissions).map(item=>[item.key,item.label]));
      const describe = (keys: string[]) => keys.map(key=>labels.get(key) ?? key).join(', ') || 'ninguno';
      const detail = preview.users.map(user=>`${user.name} · gana ${describe(user.gained)} · pierde ${describe(user.lost)}`).join('\n');
      if (!await this.confirmation.ask({title,message:`Se aplicarán juntos los cambios de ${preview.users.length} usuarios.`,
        detail,confirmLabel:title,tone:'primary'}) || this.destroy.destroyed) return;
      const result = await firstValueFrom(this.api.changeRoleAssignments(changes,preview.confirmation));
      this.selectedCandidates.clear();
      this.selectedRemovals.clear();
      this.selected = '';
      this.destination = '';
      this.picking = false;
      this.editingSet = false;
      this.result = `Accesos actualizados para ${result.users.length} usuarios.`;
      this.toast.success(this.result);
      await this.load(true);
      this.focus('[data-members-heading]');
    } catch(error) {
      this.error = apiErrorMessage(error,'No pudimos confirmar el lote de cambios.');
    } finally {
      this.busy = false;
      this.pending.emit(false);
      this.cdr.markForCheck();
    }
  }
}
